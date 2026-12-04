package handler_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func managementRequest(t *testing.T, router http.Handler, method, path, token string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var raw []byte
	if body != nil {
		var err error
		raw, err = json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	return res
}

func TestCustomerManagementAndIssuedRedemptionIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cfg := config.Config{JWTSecret: "management-isolated-test", CORSOrigin: "*", AccessTokenTTL: time.Hour, RefreshTokenTTL: 24 * time.Hour}
	svc := auth.NewService(st, cfg)
	hash, err := svc.HashPassword("Original-test-password!")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := st.CreateUserWithWallet(ctx, "admin@management.test", hash, "Admin", "Admin", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	router := server.NewRouter(cfg, st, svc, nil)
	token := deliveryTestToken(t, admin, cfg.JWTSecret)
	call := func(method, path string, in any, want int) *httptest.ResponseRecorder {
		t.Helper()
		res := managementRequest(t, router, method, path, token, in)
		if res.Code != want {
			t.Fatalf("%s %s status=%d want=%d body=%s", method, path, res.Code, want, res.Body)
		}
		return res
	}
	password := "Customer-test-password!"
	created := call("POST", "/api/v1/admin/customers", map[string]any{"email": "Creator@management.test", "displayName": "Creator", "password": password}, 201)
	var payload struct {
		Customer struct {
			ID      string  `json:"id"`
			Balance float64 `json:"balance"`
			Role    string  `json:"role"`
		} `json:"customer"`
	}
	if err := json.Unmarshal(created.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	// Administrator-created email addresses use the same canonical case as login.
	if payload.Customer.ID == "" || payload.Customer.Balance != 0 || payload.Customer.Role != "user" {
		t.Fatal("new customer must have zero wallet and user role")
	}
	id := payload.Customer.ID
	targetPath := "/api/v1/admin/customers/" + id
	call("POST", "/api/v1/admin/customers", map[string]any{"email": "creator@management.test", "displayName": "Duplicate", "password": password}, 409)
	call("POST", "/api/v1/admin/customers", map[string]any{"email": "weak@management.test", "displayName": "Weak", "password": "short"}, 400)
	pair, user, err := svc.Login(ctx, "creator@management.test", password)
	if err != nil {
		t.Fatal(err)
	}
	if res := managementRequest(t, router, "POST", "/api/v1/admin/redeem-codes", pair.AccessToken, map[string]any{}); res.Code != 403 {
		t.Fatal("creator issued credit")
	}
	call("PATCH", targetPath, map[string]any{"status": "frozen"}, 200)
	if res := managementRequest(t, router, "GET", "/api/v1/auth/me", pair.AccessToken, nil); res.Code != 401 {
		t.Fatal("frozen session remained usable")
	}
	call("PATCH", targetPath, map[string]any{"status": "active"}, 200)
	if _, err := svc.Refresh(ctx, pair.RefreshToken); err == nil {
		t.Fatal("unfreeze restored revoked refresh token")
	}
	if res := managementRequest(t, router, "GET", "/api/v1/auth/me", pair.AccessToken, nil); res.Code != 401 {
		t.Fatal("unfreeze restored old access token")
	}
	pair, _, err = svc.Login(ctx, "creator@management.test", password)
	if err != nil {
		t.Fatal(err)
	}
	call("PATCH", "/api/v1/admin/customers/"+admin.PublicID, map[string]any{"role": "user"}, 409)
	call("PATCH", "/api/v1/admin/customers/"+admin.PublicID, map[string]any{"status": "frozen"}, 409)
	call("PATCH", targetPath, map[string]any{"role": "admin"}, 200)
	if res := managementRequest(t, router, "GET", "/api/v1/auth/me", pair.AccessToken, nil); res.Code != 401 {
		t.Fatal("role change retained old access token")
	}
	call("PATCH", targetPath, map[string]any{"role": "user", "displayName": "Updated Creator"}, 200)
	pair, _, err = svc.Login(ctx, "creator@management.test", password)
	if err != nil {
		t.Fatal(err)
	}
	newPassword := "Replacement-test-password!"
	call("POST", targetPath+"/reset-password", map[string]any{"newPassword": newPassword}, 200)
	if _, _, err := svc.Login(ctx, "creator@management.test", password); err == nil {
		t.Fatal("old password still valid")
	}
	if _, _, err := svc.Login(ctx, "creator@management.test", newPassword); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Refresh(ctx, pair.RefreshToken); err == nil {
		t.Fatal("password reset retained refresh token")
	}
	issue := call("POST", "/api/v1/admin/redeem-codes", map[string]any{"requestId": "management-issue-fixture", "expectedRevision": "0", "amount": 0.05, "maxUses": 1, "expiresAt": time.Now().Add(time.Hour).UTC().Format(time.RFC3339), "label": "isolated QA"}, 201)
	var code store.IssuedRedeemCode
	if err := json.Unmarshal(issue.Body.Bytes(), &code); err != nil {
		t.Fatal(err)
	}
	if len(code.Code) != 36 || !strings.HasPrefix(code.Code, "S2V-") {
		t.Fatal("redemption code lacks secure random format")
	}
	other, err := st.CreateUserWithWallet(ctx, "other@management.test", hash, "Other", "Other", 0)
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	out := make(chan error, 2)
	for _, uid := range []int64{user.ID, other.ID} {
		go func(uid int64) { <-start; _, err := st.Redeem(ctx, uid, code.Code); out <- err }(uid)
	}
	close(start)
	success := 0
	for i := 0; i < 2; i++ {
		if <-out == nil {
			success++
		}
	}
	if success != 1 {
		t.Fatalf("single-use code accepted %d users", success)
	}
	var sum float64
	var ledger, uses, count int
	if err := st.Pool.QueryRow(ctx, `SELECT (SELECT SUM(balance)::float8 FROM wallets),(SELECT COUNT(*) FROM wallet_ledger WHERE type='redeem'),(SELECT used_count FROM redeem_codes WHERE code=$1),(SELECT COUNT(*) FROM redeem_code_uses WHERE code_id=(SELECT id FROM redeem_codes WHERE code=$1))`, code.Code).Scan(&sum, &ledger, &uses, &count); err != nil {
		t.Fatal(err)
	}
	if sum != 0.05 || ledger != 1 || uses != 1 || count != 1 {
		t.Fatalf("redemption accounting mismatch balance=%v ledger=%d uses=%d rows=%d", sum, ledger, uses, count)
	}
	var audit string
	if err := st.Pool.QueryRow(ctx, `SELECT COALESCE(string_agg(details::text,' '),'') FROM admin_audit_logs`).Scan(&audit); err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{password, newPassword, hash, code.Code} {
		if strings.Contains(audit, secret) {
			t.Fatal("audit leaked a credential or bearer redemption code")
		}
	}
	if err := st.SetSettings(ctx, map[string]string{"minio_access_key": "private-access-id", "minio_secret_key": "private-storage-secret", "cos_secret_id": "private-cos-id", "cos_secret_key": "private-cos-secret", "smtp_password": "private-mail-password"}); err != nil {
		t.Fatal(err)
	}
	settings := call("GET", "/api/v1/admin/settings", nil, 200)
	for _, secret := range []string{"private-access-id", "private-storage-secret", "private-cos-id", "private-cos-secret", "private-mail-password"} {
		if strings.Contains(settings.Body.String(), secret) {
			t.Fatal("settings disclosed stored credentials")
		}
	}
	if !strings.Contains(settings.Body.String(), `"minioAccessKeyConfigured":true`) || !strings.Contains(settings.Body.String(), `"cosSecretIdConfigured":true`) {
		t.Fatal("settings omitted configured flags")
	}
	call("PUT", "/api/v1/admin/settings", map[string]any{"minioAccessKey": "", "cosSecretId": ""}, 200)
	for key, want := range map[string]string{"minio_access_key": "private-access-id", "cos_secret_id": "private-cos-id"} {
		value, err := st.GetSetting(ctx, key)
		if err != nil || value != want {
			t.Fatal("blank write cleared stored credential")
		}
	}
	call("POST", "/api/v1/admin/redeem-codes", map[string]any{"amount": -1, "maxUses": 1, "expiresAt": time.Now().Add(time.Hour)}, 400)
	if _, err := st.Pool.Exec(ctx, `CREATE FUNCTION reject_customer_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='customer.create' THEN RAISE EXCEPTION 'isolated audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_customer_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION reject_customer_audit()`); err != nil {
		t.Fatal(err)
	}
	call("POST", "/api/v1/admin/customers", map[string]any{"email": "rollback@management.test", "displayName": "Rollback", "password": password}, 500)
	if exists, err := st.EmailExists(ctx, "rollback@management.test"); err != nil || exists {
		t.Fatal("audit failure left unaudited customer")
	}
	call("PATCH", "/api/v1/admin/customers/"+other.PublicID, map[string]any{"role": "admin"}, 200)
	role := "user"
	adminChanges := make(chan error, 2)
	gate := make(chan struct{})
	for _, change := range []struct {
		actor  int64
		target string
	}{{admin.ID, other.PublicID}, {other.ID, admin.PublicID}} {
		go func(actor int64, target string) {
			<-gate
			_, err := st.UpdateAdminCustomer(ctx, actor, target, store.AdminCustomerPatch{Role: &role})
			adminChanges <- err
		}(change.actor, change.target)
	}
	close(gate)
	changed := 0
	for i := 0; i < 2; i++ {
		if <-adminChanges == nil {
			changed++
		}
	}
	var administrators int
	if err := st.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE role='admin' AND status='active' AND deleted_at IS NULL`).Scan(&administrators); err != nil {
		t.Fatal(err)
	}
	if changed != 1 || administrators != 1 {
		t.Fatalf("concurrent admin changes removed all operators: changed=%d administrators=%d", changed, administrators)
	}
}

func TestProjectFolderManagementAndTaskKeywordIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	owner, err := st.CreateUserWithWallet(ctx, "owner@folders.test", "unused", "Owner", "Owner", 0)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "other@folders.test", "unused", "Other", "Other", 0)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, owner.ID, "Folder test", "", false)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{JWTSecret: "folders-isolated-test", CORSOrigin: "*"}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	token := deliveryTestToken(t, owner, cfg.JWTSecret)
	base := "/api/v1/client/projects/" + project.ID
	call := func(method, path string, in any, want int) *httptest.ResponseRecorder {
		t.Helper()
		res := managementRequest(t, router, method, path, token, in)
		if res.Code != want {
			t.Fatalf("%s %s status=%d want=%d body=%s", method, path, res.Code, want, res.Body)
		}
		return res
	}
	call("POST", base+"/folders", map[string]any{"parentPath": []string{"资产", "人物"}, "name": "草稿"}, 201)
	call("POST", base+"/folders", map[string]any{"parentPath": []string{"资产", "人物"}, "name": "草稿"}, 409)
	call("POST", base+"/folders", map[string]any{"parentPath": []string{}, "name": "根目录"}, 400)
	call("POST", base+"/folders", map[string]any{"parentPath": []string{"资产", ".."}, "name": "bad"}, 400)
	call("PATCH", base+"/folders", map[string]any{"path": []string{"资产", "人物"}, "name": "人像"}, 409)
	call("POST", base+"/folders/delete", map[string]any{"path": []string{"视频", "正片镜头"}}, 409)
	if res := managementRequest(t, router, "POST", base+"/folders", deliveryTestToken(t, other, cfg.JWTSecret), map[string]any{"parentPath": []string{"资产"}, "name": "not-owned"}); res.Code != 404 {
		t.Fatal("folder owner isolation failed")
	}
	item := store.FsItem{ID: "ast_test_folder", Name: "Portrait 100%.png", Type: "image", Size: "1 B", StoragePath: "", RemoteURL: "https://private-storage.test/secret?token=hidden"}
	if _, _, err := st.AddProjectFile(ctx, owner.ID, project.ID, []string{"资产", "人物", "草稿"}, item); err != nil {
		t.Fatal(err)
	}
	if res := managementRequest(t, router, "GET", "/api/v1/client/assets/"+item.ID, deliveryTestToken(t, other, cfg.JWTSecret), nil); res.Code != 404 {
		t.Fatal("asset-ID preview crossed account boundary")
	}
	call("POST", base+"/folders/delete", map[string]any{"path": []string{"资产", "人物", "草稿"}}, 409)
	call("PATCH", base+"/folders", map[string]any{"path": []string{"资产", "人物", "草稿"}, "name": "成稿"}, 200)
	call("POST", base+"/folders/move", map[string]any{"path": []string{"资产", "人物", "成稿"}, "destinationPath": []string{"资产", "人物", "成稿"}}, 400)
	call("POST", base+"/folders/move", map[string]any{"path": []string{"资产", "人物", "成稿"}, "destinationPath": []string{"资产", "场景"}}, 200)
	search := call("GET", base+"/assets?keyword=100%25&type=image", nil, 200)
	if !strings.Contains(search.Body.String(), `"folderPath":["资产","场景","成稿"]`) || strings.Contains(search.Body.String(), "token=hidden") {
		t.Fatal("search path or safe media DTO differs")
	}
	call("DELETE", base+"/files/"+item.ID, nil, 200)
	call("POST", base+"/folders/delete", map[string]any{"path": []string{"资产", "场景", "成稿"}}, 200)
	var wg sync.WaitGroup
	failures := make(chan error, 16)
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func(i int) {
			defer wg.Done()
			_, _, err := st.CreateProjectFolder(ctx, owner.ID, project.ID, []string{"资产", "素材"}, fmt.Sprintf("folder-%d", i))
			failures <- err
		}(i)
		go func(i int) {
			defer wg.Done()
			_, _, err := st.AddProjectFile(ctx, owner.ID, project.ID, []string{"资产", "素材"}, store.FsItem{ID: fmt.Sprintf("ast_parallel_%d", i), Name: "file.png", Type: "image"})
			failures <- err
		}(i)
	}
	wg.Wait()
	close(failures)
	for err := range failures {
		if err != nil {
			t.Fatal(err)
		}
	}
	current, err := st.GetProject(ctx, owner.ID, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	materials := current.Folders["资产"].Folders["素材"]
	if len(materials.Folders) != 8 || len(materials.Items) != 8 {
		t.Fatalf("concurrent JSON tree update lost data folders=%d items=%d", len(materials.Folders), len(materials.Items))
	}
	for i := 0; i < 25; i++ {
		status := "completed"
		if i%2 == 0 {
			status = "failed"
		}
		if _, err := st.Pool.Exec(ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,duration_sec,resolution,cost) VALUES($1,$2,$3,'文生视频',$4,5,'768P',0)`, fmt.Sprintf("tsk_search_%d", i), owner.ID, fmt.Sprintf("Needle scene %d", i), status); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.Pool.Exec(ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,duration_sec,resolution,cost) VALUES('tsk_other_owner',$1,'Needle other','文生视频','failed',5,'768P',0)`, other.ID); err != nil {
		t.Fatal(err)
	}
	res := call("GET", "/api/v1/client/tasks?keyword=NEEDLE&status=失败&page=2&pageSize=10", nil, 200)
	var result struct {
		Total  int              `json:"total"`
		Items  []map[string]any `json:"items"`
		Counts map[string]int   `json:"counts"`
	}
	if err := json.Unmarshal(res.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	if result.Total != 13 || len(result.Items) != 3 || result.Counts["全部"] != 25 || result.Counts["失败"] != 13 {
		t.Fatalf("cross-page task search differs total=%d items=%d counts=%v", result.Total, len(result.Items), result.Counts)
	}
}
