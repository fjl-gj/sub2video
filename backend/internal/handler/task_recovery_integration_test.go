package handler_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func TestTaskRecoveryImageOrphanHTTPIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx := context.Background()
	admin, err := st.CreateUserWithWallet(ctx, "recovery-admin@http.test", "unused", "Admin", "Admin", 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	owner, err := st.CreateUserWithWallet(ctx, "recovery-owner@http.test", "unused", "Owner", "Owner", 10)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.ResolveCurrentProjectID(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{JWTSecret: "recovery-http-fixture", SecretKey: "recovery-secret", UploadDir: t.TempDir()}
	settings := store.DefaultImageSettings()
	settings.Enabled, settings.BaseURL, settings.APIKey = true, "https://unused-provider.example.test/v1", "fixture-only"
	settings.Models[0].Enabled = true
	settings.Models[0].Prices = []store.ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
	settings, err = st.SaveImageSettings(ctx, cfg.SecretKey, settings)
	if err != nil {
		t.Fatal(err)
	}
	created, err := st.CreateImageTask(ctx, owner.ID, store.ImageTaskInput{ImageParams: store.ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1}, Prompt: "fixture", ProjectID: project, ClientRequestID: "image-orphan-http", PricingRevision: fmt.Sprint(settings.Revision)})
	if err != nil {
		t.Fatal(err)
	}
	task, err := st.ClaimImageTask(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := st.StartImageSubmit(ctx, task); err != nil {
		t.Fatal(err)
	}
	if err := st.ImageSubmissionUnknown(ctx, task, "lost-database-record"); err != nil {
		t.Fatal(err)
	}
	detail, err := st.GetAdminTaskDetail(ctx, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	adminToken, ownerToken := deliveryTestToken(t, admin, cfg.JWTSecret), deliveryTestToken(t, owner, cfg.JWTSecret)
	body := map[string]any{"action": "retry_delivery", "confirmed": true, "evidence": "核对本地已保存的生成图片，恢复交付且不重新生成", "recoveryVersion": detail["recoveryVersion"]}
	post := func(token string) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/tasks/"+created.Task.ID+"/reconcile", bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	if res := post(ownerToken); res.Code != http.StatusForbidden {
		t.Fatalf("creator can recover task: %d %s", res.Code, res.Body)
	}
	if res := post(adminToken); res.Code != http.StatusConflict || !strings.Contains(res.Body.String(), "DELIVERY_FILE_UNAVAILABLE") {
		t.Fatalf("missing local result accepted: %d %s", res.Code, res.Body)
	}
	path := filepath.Join(cfg.UploadDir, "image-results", created.Task.ID+".png")
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		t.Fatal(err)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 2, 1))); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, picture.Bytes(), 0o600); err != nil {
		t.Fatal(err)
	}
	if res := post(adminToken); res.Code != http.StatusOK || strings.Contains(res.Body.String(), `"alreadyResolved":true`) {
		t.Fatalf("orphan file recovery failed: %d %s", res.Code, res.Body)
	}
	reclaimed, err := st.ClaimImageTask(ctx)
	if err != nil || reclaimed.SpoolPath != path || len(reclaimed.Results) != 1 {
		t.Fatalf("recovered file not scheduled for storage: %+v %v", reclaimed, err)
	}
	result := reclaimed.Results[0]
	result.URL = "https://storage.example.test/result.png"
	if err := st.CompleteImageTask(ctx, reclaimed, []store.ImageResult{result}, nil, "lost-database-record"); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if res := post(adminToken); res.Code != http.StatusOK || !strings.Contains(res.Body.String(), `"alreadyResolved":true`) {
		t.Fatalf("completed recovery replay reread deleted spool: %d %s", res.Code, res.Body)
	}
	if balance, _ := st.GetBalance(ctx, owner.ID); balance != 9.75 {
		t.Fatalf("recovery changed charge: %v", balance)
	}
	for _, action := range []string{"refund_accepted", "refund"} {
		t.Run("orphan registration with "+action, func(t *testing.T) {
			created, err = st.CreateImageTask(ctx, owner.ID, store.ImageTaskInput{ImageParams: store.ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1}, Prompt: "fixture", ProjectID: project, ClientRequestID: "orphan-cleanup-" + action, PricingRevision: fmt.Sprint(settings.Revision)})
			if err != nil {
				t.Fatal(err)
			}
			task, err := st.ClaimImageTask(ctx)
			if err != nil {
				t.Fatal(err)
			}
			if err := st.StartImageSubmit(ctx, task); err != nil {
				t.Fatal(err)
			}
			if err := st.ImageSubmissionUnknown(ctx, task, "lost-spool-record"); err != nil {
				t.Fatal(err)
			}
			path := filepath.Join(cfg.UploadDir, "image-results", task.ID+".jpg")
			if err := os.WriteFile(path, []byte("partial file still needs cleanup"), 0o600); err != nil {
				t.Fatal(err)
			}
			detail, err := st.GetAdminTaskDetail(ctx, task.ID)
			if err != nil {
				t.Fatal(err)
			}
			body = map[string]any{"action": action, "confirmed": true, "evidence": "管理员核对后终止当前任务，登记已有本地文件供清理", "recoveryVersion": detail["recoveryVersion"]}
			for range 2 {
				if res := post(adminToken); res.Code != http.StatusOK {
					t.Fatalf("orphan refund failed: %d %s", res.Code, res.Body)
				}
			}
			var retained, status string
			var refunds int
			if err := st.Pool.QueryRow(ctx, `SELECT image_spool_path,status,(SELECT COUNT(*) FROM wallet_ledger WHERE ref_id=$2 AND type='task_refund') FROM generation_tasks WHERE id=$1`, task.InternalID, task.ID).Scan(&retained, &status, &refunds); err != nil {
				t.Fatal(err)
			}
			if retained != path || status != "failed" || refunds != 1 {
				t.Fatalf("refund lost orphan cleanup: path=%s status=%s refunds=%d", retained, status, refunds)
			}
			if balance, _ := st.GetBalance(ctx, owner.ID); balance != 9.75 {
				t.Fatalf("orphan refund changed earlier charge: %v", balance)
			}
		})
	}
}
