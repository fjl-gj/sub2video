package handler_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
)

func TestTrashAPIResourceLifecycleAndOwnerIsolationIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cfg := config.Config{JWTSecret: "trash-api-isolated-test", CORSOrigin: "*", AccessTokenTTL: time.Hour, RefreshTokenTTL: 24 * time.Hour}
	svc := auth.NewService(st, cfg)
	user, err := st.CreateUserWithWallet(ctx, "owner@trash.test", "unused-test-hash", "Owner", "Owner", 100)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "other@trash.test", "unused-test-hash", "Other", "Other", 50)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, user.ID, "恢复项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := st.CreateProject(ctx, other.ID, "其他项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	for _, fixture := range []struct {
		id, kind, status string
		uncertain        bool
	}{{"tsk_api_video", "video", "completed", false}, {"tsk_api_image", "image", "completed", false}, {"tsk_api_queued", "video", "queued", false}, {"tsk_api_review", "image", "running", true}} {
		parent := project.ID
		if fixture.status != "completed" {
			parent = ""
		}
		if _, err := st.Pool.Exec(ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,progress,duration_sec,resolution,cost,project_public_id,task_kind,submit_uncertain) VALUES($1,$2,$1,'文生视频',$3,100,5,'768P',1,NULLIF($4,''),$5,$6)`, fixture.id, user.ID, fixture.status, parent, fixture.kind, fixture.uncertain); err != nil {
			t.Fatal(err)
		}
	}
	router := server.NewRouter(cfg, st, svc, nil)
	token := deliveryTestToken(t, user, cfg.JWTSecret)
	foreignToken := deliveryTestToken(t, other, cfg.JWTSecret)
	call := func(method, path string, body any, want int) map[string]any {
		t.Helper()
		res := managementRequest(t, router, method, path, token, body)
		if res.Code != want {
			t.Fatalf("%s %s: got %d want %d: %s", method, path, res.Code, want, res.Body.String())
		}
		var data map[string]any
		if err := json.Unmarshal(res.Body.Bytes(), &data); err != nil {
			t.Fatal(err)
		}
		return data
	}
	for _, path := range []string{"/api/v1/client/trash", "/api/v1/client/trash/settings"} {
		if res := managementRequest(t, router, http.MethodGet, path, "", nil); res.Code != 401 {
			t.Fatalf("anonymous trash read: %d", res.Code)
		}
	}
	settings := call("GET", "/api/v1/client/trash/settings", nil, 200)
	if settings["retentionDays"] != float64(30) || settings["minRetentionDays"] != float64(1) || settings["maxRetentionDays"] != float64(365) {
		t.Fatalf("unexpected settings contract: %v", settings)
	}
	for _, body := range []map[string]any{{"retentionDays": 0}, {"retentionDays": 366}, {"retentionDays": 1.5}, {"retentionDays": 1, "userId": other.ID}} {
		call("PATCH", "/api/v1/client/trash/settings", body, 400)
	}
	call("PATCH", "/api/v1/client/trash/settings", map[string]any{"retentionDays": 1}, 200)
	for _, id := range []string{"tsk_api_queued", "tsk_api_review"} {
		call("POST", "/api/v1/client/tasks/"+id+"/trash", nil, 409)
	}
	for _, operation := range []struct{ method, path string }{{"POST", "/api/v1/client/tasks/tsk_api_video/trash"}, {"POST", "/api/v1/client/tasks/tsk_api_video/restore"}, {"DELETE", "/api/v1/client/tasks/tsk_api_video?permanent=true"}, {"POST", "/api/v1/client/projects/" + project.ID + "/trash"}, {"POST", "/api/v1/client/projects/" + project.ID + "/restore"}, {"DELETE", "/api/v1/client/projects/" + project.ID + "?permanent=true"}} {
		if res := managementRequest(t, router, operation.method, operation.path, foreignToken, nil); res.Code != 404 {
			t.Fatalf("cross-owner %s %s returned %d; expected 404", operation.method, operation.path, res.Code)
		}
	}
	call("POST", "/api/v1/client/projects/"+foreign.ID+"/trash", nil, 404)
	projects, err := st.ListProjects(ctx, user.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range projects {
		if p.IsDefault {
			call("POST", "/api/v1/client/projects/"+p.ID+"/trash", nil, 409)
		}
	}
	for _, id := range []string{"tsk_api_video", "tsk_api_image"} {
		call("POST", "/api/v1/client/tasks/"+id+"/trash", nil, 200)
		call("GET", "/api/v1/client/tasks/"+id, nil, 404)
	}
	call("GET", "/api/v1/client/images/tasks/tsk_api_image", nil, 404)
	call("GET", "/api/v1/client/images/tasks/tsk_api_image/result", nil, 404)
	for _, path := range []string{"/api/v1/client/tasks", "/api/v1/client/images/tasks"} {
		data := call("GET", path, nil, 200)
		raw, _ := json.Marshal(data["items"])
		if strings.Contains(string(raw), "tsk_api_video") || strings.Contains(string(raw), "tsk_api_image") {
			t.Fatalf("trashed content leaked through %s", path)
		}
	}
	trash := call("GET", "/api/v1/client/trash?kind=task&page=0&pageSize=1000", nil, 200)
	if trash["total"] != float64(2) || trash["page"] != float64(1) || trash["pageSize"] != float64(100) {
		t.Fatalf("trash pagination/filter mismatch: %v", trash)
	}
	items := trash["items"].([]any)
	beforeExpiry := map[string]string{}
	for _, raw := range items {
		item := raw.(map[string]any)
		beforeExpiry[item["id"].(string)] = item["expiresAt"].(string)
	}
	call("PATCH", "/api/v1/client/trash/settings", map[string]any{"retentionDays": 365}, 200)
	updated := call("GET", "/api/v1/client/trash?kind=task", nil, 200)
	for _, raw := range updated["items"].([]any) {
		item := raw.(map[string]any)
		if item["expiresAt"] != beforeExpiry[item["id"].(string)] {
			t.Fatal("retention settings changed an existing entry's deadline")
		}
	}
	call("GET", "/api/v1/client/trash?kind=unsupported", nil, 400)
	foreignTrash := managementRequest(t, router, "GET", "/api/v1/client/trash", foreignToken, nil)
	if foreignTrash.Code != 200 || strings.Contains(foreignTrash.Body.String(), "tsk_api_video") {
		t.Fatal("trash listing leaked another user's entry")
	}
	for _, id := range []string{"tsk_api_video", "tsk_api_image"} {
		call("POST", "/api/v1/client/tasks/"+id+"/restore", nil, 200)
		call("GET", "/api/v1/client/tasks/"+id, nil, 200)
	}
	call("POST", "/api/v1/client/projects/"+project.ID+"/trash", nil, 200)
	call("GET", "/api/v1/client/projects/"+project.ID+"/tree", nil, 404)
	call("GET", "/api/v1/client/tasks/tsk_api_video", nil, 404)
	call("GET", "/api/v1/client/images/tasks/tsk_api_image", nil, 404)
	call("POST", "/api/v1/client/projects/"+project.ID+"/restore", nil, 200)
	call("GET", "/api/v1/client/tasks/tsk_api_video", nil, 200)
	call("POST", "/api/v1/client/tasks/tsk_api_video/trash", nil, 200)
	call("DELETE", "/api/v1/client/tasks/tsk_api_video", nil, 400)
	call("DELETE", "/api/v1/client/tasks/tsk_api_video?permanent=true", nil, 200)
	call("POST", "/api/v1/client/tasks/tsk_api_video/restore", nil, 404)
	call("GET", "/api/v1/client/tasks/tsk_api_video", nil, 404)
	call("POST", "/api/v1/client/projects/"+project.ID+"/trash", nil, 200)
	call("DELETE", "/api/v1/client/projects/"+project.ID, nil, 400)
	call("DELETE", "/api/v1/client/projects/"+project.ID+"?permanent=true", nil, 200)
	call("POST", "/api/v1/client/projects/"+project.ID+"/restore", nil, 404)
	call("GET", "/api/v1/client/images/tasks/tsk_api_image", nil, 404)
	var balance float64
	if err := st.Pool.QueryRow(ctx, `SELECT balance::float8 FROM wallets WHERE user_id=$1`, user.ID).Scan(&balance); err != nil || balance != 100 {
		t.Fatalf("trash API changed wallet: %v %v", balance, err)
	}
	var financialRows int
	if err := st.Pool.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1)+(SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1)`, user.ID).Scan(&financialRows); err != nil || financialRows != 0 {
		t.Fatalf("trash API created accounting records: %d %v", financialRows, err)
	}
	if _, err := st.GetUserByID(ctx, user.ID); err != nil {
		t.Fatal(fmt.Errorf("trash API changed account identity: %w", err))
	}
}
