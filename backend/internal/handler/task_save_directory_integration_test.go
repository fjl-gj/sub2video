package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
)

// Real isolated PostgreSQL checks the public folderPath binding and forwarding.
// Saving only indexes an existing object: no worker or object server is used.
func TestTaskSaveSelectedDirectoryHTTPContractIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	owner, err := st.CreateUserWithWallet(ctx, "owner@save-directory.test", "unused", "Owner", "Owner workspace", 100)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "other@save-directory.test", "unused", "Other", "Other workspace", 100)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, owner.ID, "保存目录测试", "", false)
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := st.CreateProject(ctx, other.ID, "其他账号项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	_, episodePath, err := st.CreateProjectFolder(ctx, owner.ID, project.ID, []string{"视频"}, "EP001")
	if err != nil {
		t.Fatal(err)
	}
	_, selectedPath, err := st.CreateProjectFolder(ctx, owner.ID, project.ID, episodePath, "已选镜头")
	if err != nil {
		t.Fatal(err)
	}
	const persistedObject = "https://objects.example.test/existing-delivery.mp4"
	for _, id := range []string{"tsk_save_http_invalid_type", "tsk_save_http_foreign_project", "tsk_save_http_selected"} {
		if _, err := st.Pool.Exec(ctx, `INSERT INTO generation_tasks
(public_id,user_id,title,workflow,status,progress,duration_sec,resolution,cost,result_oss_url,completed_at)
VALUES ($1,$2,'保存目录 HTTP 测试','文生视频','completed',100,5,'768P',1,$3,NOW())`, id, owner.ID, persistedObject); err != nil {
			t.Fatal(err)
		}
	}
	cfg := config.Config{JWTSecret: "save-directory-integration-only", CORSOrigin: "*"}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	token := deliveryTestToken(t, owner, cfg.JWTSecret)
	type financialState struct {
		balance               float64
		tasks, orders, ledger int
	}
	snapshot := func() financialState {
		t.Helper()
		var value financialState
		if err := st.Pool.QueryRow(ctx, `SELECT
(SELECT balance::float8 FROM wallets WHERE user_id=$1),
(SELECT COUNT(*) FROM generation_tasks WHERE user_id=$1),
(SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1),
(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1)`, owner.ID).Scan(&value.balance, &value.tasks, &value.orders, &value.ledger); err != nil {
			t.Fatal(err)
		}
		return value
	}
	before := snapshot()
	for _, tc := range []struct {
		name, task, project string
		path                any
		status              int
	}{
		{"invalid_folder_path_type", "tsk_save_http_invalid_type", project.ID, "视频/EP001", http.StatusBadRequest},
		{"foreign_project", "tsk_save_http_foreign_project", foreign.ID, []string{"视频", "正片镜头"}, http.StatusNotFound},
	} {
		t.Run(tc.name, func(t *testing.T) {
			result := managementRequest(t, router, http.MethodPost, "/api/v1/client/tasks/"+tc.task+"/save-to-project", token, map[string]any{"projectId": tc.project, "folderPath": tc.path})
			if result.Code != tc.status {
				t.Fatalf("save status=%d want=%d body=%s", result.Code, tc.status, result.Body.String())
			}
			detail, err := st.GetClientTaskDetail(ctx, owner.ID, tc.task)
			if err != nil || detail.SavedToProject || detail.SavedDestination != nil {
				t.Fatalf("rejected save changed task destination: detail=%+v err=%v", detail, err)
			}
			for _, target := range []struct {
				userID int64
				id     string
			}{{owner.ID, project.ID}, {other.ID, foreign.ID}} {
				stored, err := st.GetProject(ctx, target.userID, target.id)
				if err != nil || stored.FileCount != 0 {
					t.Fatalf("rejected save added an asset: project=%+v err=%v", stored, err)
				}
			}
			if after := snapshot(); after != before {
				t.Fatalf("rejected save changed financial state: before=%+v after=%+v", before, after)
			}
		})
	}
	result := managementRequest(t, router, http.MethodPost, "/api/v1/client/tasks/tsk_save_http_selected/save-to-project", token, map[string]any{"projectId": project.ID, "folderPath": selectedPath})
	if result.Code != http.StatusOK {
		t.Fatalf("selected-directory save status=%d body=%s", result.Code, result.Body.String())
	}
	var saved struct {
		Asset struct {
			ID         string `json:"id"`
			SourceTask string `json:"sourceTask"`
		} `json:"asset"`
		Path []string `json:"path"`
	}
	if err := json.Unmarshal(result.Body.Bytes(), &saved); err != nil {
		t.Fatal(err)
	}
	if saved.Asset.ID == "" || saved.Asset.SourceTask != "tsk_save_http_selected" || !reflect.DeepEqual(saved.Path, selectedPath) {
		t.Fatalf("HTTP handler did not forward selected directory: response=%+v wantPath=%v", saved, selectedPath)
	}
	detail, err := st.GetClientTaskDetail(ctx, owner.ID, "tsk_save_http_selected")
	if err != nil || !detail.SavedToProject || detail.SavedDestination == nil || detail.SavedDestination.ProjectID != project.ID || !reflect.DeepEqual(detail.SavedDestination.FolderPath, selectedPath) {
		t.Fatalf("reloaded task lost selected directory: detail=%+v err=%v", detail, err)
	}
	asset, assetProjectID, err := st.FindUserAsset(ctx, owner.ID, saved.Asset.ID)
	if err != nil || assetProjectID != project.ID || asset.RemoteURL != persistedObject || asset.StoragePath != "" {
		t.Fatalf("saving changed the existing object: asset=%+v project=%s err=%v", asset, assetProjectID, err)
	}
	var taskObject string
	if err := st.Pool.QueryRow(ctx, `SELECT result_oss_url FROM generation_tasks WHERE public_id='tsk_save_http_selected'`).Scan(&taskObject); err != nil || taskObject != persistedObject {
		t.Fatalf("saving changed persisted task object: object=%q err=%v", taskObject, err)
	}
	if after := snapshot(); after != before {
		t.Fatalf("saving an existing delivery changed financial state: before=%+v after=%+v", before, after)
	}
}
