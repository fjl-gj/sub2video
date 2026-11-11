package handler_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func TestImageHTTPPermissionsAndCanvasContractIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx := context.Background()
	admin, err := st.CreateUserWithWallet(ctx, "image-admin@http.test", "unused", "Admin", "Admin", 10)
	if err != nil {
		t.Fatal(err)
	}
	owner, err := st.CreateUserWithWallet(ctx, "image-owner@http.test", "unused", "Owner", "Owner", 10)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "image-other@http.test", "unused", "Other", "Other", 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	cfg := config.Config{JWTSecret: "image-http-fixture-jwt", SecretKey: "image-http-fixture-secret", CORSOrigin: "*"}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	call := func(method, path, token string, body any) *httptest.ResponseRecorder {
		t.Helper()
		raw, _ := json.Marshal(body)
		req := httptest.NewRequest(method, path, bytes.NewReader(raw))
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		router.ServeHTTP(rec, req)
		return rec
	}
	adminToken := deliveryTestToken(t, admin, cfg.JWTSecret)
	ownerToken := deliveryTestToken(t, owner, cfg.JWTSecret)
	otherToken := deliveryTestToken(t, other, cfg.JWTSecret)
	if res := call("GET", "/api/v1/admin/image-settings", ownerToken, nil); res.Code != 403 {
		t.Fatal("creator may read supplier image settings")
	}
	if res := call("GET", "/api/v1/client/images/catalog", "", nil); res.Code != 401 {
		t.Fatal("anonymous image catalog access")
	}
	settings := store.DefaultImageSettings()
	settings.BaseURL = "https://images.example.test/v1"
	settings.APIKey = "write-only-fixture-token"
	res := call("PUT", "/api/v1/admin/image-settings", adminToken, settings)
	if res.Code != 200 || strings.Contains(res.Body.String(), "write-only-fixture-token") || !strings.Contains(res.Body.String(), `"apiKeyConfigured":true`) {
		t.Fatalf("image config failed or leaked key: status %d", res.Code)
	}
	project, err := st.ResolveCurrentProjectID(ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	active, err := st.GetImageSettings(ctx)
	if err != nil {
		t.Fatal(err)
	}
	active.Enabled = true
	active.Models[0].Enabled = true
	active.Models[0].Prices = []store.ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
	active, err = st.SaveImageSettings(ctx, cfg.SecretKey, active)
	if err != nil {
		t.Fatal(err)
	}
	res = call("POST", "/api/v1/client/images/tasks", ownerToken, map[string]any{"modelId": "gpt-image-2", "prompt": "stale image fixture", "size": "1024x1024", "quality": "low", "count": 1, "clientRequestId": "stale-image-http-request", "projectId": project, "pricingRevision": fmt.Sprint(active.Revision - 1)})
	if res.Code != 409 || !strings.Contains(res.Body.String(), `"code":"PRICING_CHANGED"`) {
		t.Fatalf("stale price must provide a recoverable receipt: %d %s", res.Code, res.Body.String())
	}
	var taskCount, orderCount, ledgerCount int
	var balance float64
	if err = st.Pool.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM generation_tasks),(SELECT COUNT(*) FROM consumption_orders),(SELECT COUNT(*) FROM wallet_ledger),(SELECT balance::float8 FROM wallets WHERE user_id=$1)`, owner.ID).Scan(&taskCount, &orderCount, &ledgerCount, &balance); err != nil {
		t.Fatal(err)
	}
	if taskCount != 0 || orderCount != 0 || ledgerCount != 0 || balance != 10 {
		t.Fatal("stale pricing receipt created or charged a task")
	}
	if err = st.SetSettings(ctx, map[string]string{"storage_provider": "minio", "minio_endpoint": "127.0.0.1:10000", "minio_access_key": "fixture-only", "minio_secret_key": "fixture-only", "minio_bucket": "media"}); err != nil {
		t.Fatal(err)
	}
	active.Models[0].Prices[0].PricePerImage = 20
	active, err = st.SaveImageSettings(ctx, cfg.SecretKey, active)
	if err != nil {
		t.Fatal(err)
	}
	request := map[string]any{"modelId": "gpt-image-2", "prompt": "insufficient image fixture", "size": "1024x1024", "quality": "low", "count": 1, "clientRequestId": "insufficient-image-http-request", "projectId": project, "pricingRevision": fmt.Sprint(active.Revision)}
	res = call("POST", "/api/v1/client/images/tasks", ownerToken, request)
	if res.Code != 402 || !strings.Contains(res.Body.String(), `"code":"INSUFFICIENT_BALANCE"`) {
		t.Fatalf("insufficient balance must provide a definite rejection receipt: %d %s", res.Code, res.Body.String())
	}
	request["prompt"] = ""
	res = call("POST", "/api/v1/client/images/tasks", ownerToken, request)
	if res.Code != 400 || !strings.Contains(res.Body.String(), `"code":"BAD_REQUEST"`) {
		t.Fatalf("invalid prompt must provide a definite rejection receipt: %d %s", res.Code, res.Body.String())
	}
	if err = st.Pool.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM generation_tasks),(SELECT COUNT(*) FROM consumption_orders),(SELECT COUNT(*) FROM wallet_ledger),(SELECT balance::float8 FROM wallets WHERE user_id=$1)`, owner.ID).Scan(&taskCount, &orderCount, &ledgerCount, &balance); err != nil {
		t.Fatal(err)
	}
	if taskCount != 0 || orderCount != 0 || ledgerCount != 0 || balance != 10 {
		t.Fatal("rejected image request created or charged a task")
	}
	base := "/api/v1/client/projects/" + project + "/canvas"
	doc := map[string]any{"expectedRevision": 0, "nodes": []any{}, "viewport": map[string]any{"x": 0, "y": 0, "zoom": 1}, "draft": map[string]any{"prompt": "fixture", "modelId": "gpt-image-2", "size": "1024x1024", "quality": "low"}}
	if res = call("PUT", base, ownerToken, doc); res.Code != 200 {
		t.Fatalf("canvas save status=%d %s", res.Code, res.Body.String())
	}
	if res = call("PUT", base, ownerToken, doc); res.Code != 409 || !strings.Contains(res.Body.String(), `"code":"CANVAS_CONFLICT"`) {
		t.Fatalf("stale canvas not rejected: %d", res.Code)
	}
	if res = call("GET", base, otherToken, nil); res.Code != 404 {
		t.Fatal("cross-owner canvas readable")
	}
	doc["expectedRevision"] = 1
	doc["url"] = "data:image/png;base64,do-not-store"
	if res = call("PUT", base, ownerToken, doc); res.Code != 400 {
		t.Fatal("canvas accepted undeclared media URL")
	}
	delete(doc, "url")
	sourceProject, err := st.CreateProject(ctx, owner.ID, "Source project", "", false)
	if err != nil {
		t.Fatal(err)
	}
	sourceAssetID := store.NewAssetID()
	if _, _, err = st.AddProjectFile(ctx, owner.ID, sourceProject.ID, []string{"资产", "素材"}, store.FsItem{ID: sourceAssetID, Name: "source.png", Type: "image", MimeType: "image/png"}); err != nil {
		t.Fatal(err)
	}
	doc["nodes"] = []any{map[string]any{"id": "forged_source", "type": "image", "x": 0, "y": 0, "width": 240, "height": 160, "assetId": sourceAssetID, "assetProjectId": project}}
	if res = call("PUT", base, ownerToken, doc); res.Code != 400 || !strings.Contains(res.Body.String(), `"code":"BAD_REQUEST"`) {
		t.Fatalf("forged source project must return400 BAD_REQUEST: %d %s", res.Code, res.Body.String())
	}
	imageID := store.NewTaskID()
	params, _ := json.Marshal(store.ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1})
	results, _ := json.Marshal([]store.ImageResult{{ID: imageID + "_1", URL: "https://objects.example.test/private.png", MimeType: "image/png", Width: 1536, Height: 1024}})
	if _, err = st.Pool.Exec(ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,progress,duration_sec,resolution,cost,task_kind,execution_mode,image_params,image_results,result_oss_url) VALUES($1,$2,'Fixture image','图片创作','completed',100,0,'1024x1024',0.25,'image','image_api',$3::jsonb,$4::jsonb,'https://objects.example.test/private.png')`, imageID, owner.ID, string(params), string(results)); err != nil {
		t.Fatal(err)
	}
	res = call(http.MethodGet, "/api/v1/client/tasks/"+imageID, ownerToken, nil)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `"kind":"image"`) || !strings.Contains(res.Body.String(), `/api/v1/client/images/tasks/`+imageID+`/result`) || strings.Contains(res.Body.String(), "objects.example.test") {
		t.Fatalf("unified image task detail wrong: status=%d %s", res.Code, res.Body.String())
	}
	if res = call("GET", "/api/v1/client/images/tasks/"+imageID, otherToken, nil); res.Code != 404 {
		t.Fatal("cross-owner image readable")
	}
	res = call("GET", "/api/v1/admin/tasks/"+imageID, adminToken, nil)
	if res.Code != 200 || !strings.Contains(res.Body.String(), `/api/v1/admin/tasks/`+imageID+`/image`) {
		t.Fatalf("admin image result API wrong: %d %s", res.Code, res.Body.String())
	}
	res = call("POST", "/api/v1/admin/tasks/"+imageID+"/reconcile", adminToken, map[string]any{"action": "resume", "upstreamTaskId": "must-not-query", "evidence": "这是充分长度的隔离测试核对依据。", "confirmed": true})
	if res.Code != 400 {
		t.Fatalf("image resume must fail before any supplier query: %d", res.Code)
	}
}
