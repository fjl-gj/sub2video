package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func TestAdminFinanceHTTPPermissionsAndMaskedHistory(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cfg := config.Config{JWTSecret: "finance-isolated-test", CORSOrigin: "*", AccessTokenTTL: time.Hour}
	admin, err := st.CreateUserWithWallet(ctx, "admin@finance.test", "unused", "Admin", "Finance", 0)
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUserWithWallet(ctx, "creator@finance.test", "unused", "Creator", "Finance", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	adminToken := deliveryTestToken(t, admin, cfg.JWTSecret)
	userToken := deliveryTestToken(t, user, cfg.JWTSecret)
	code, err := st.IssueRedeemCode(ctx, admin.ID, store.RedeemCodeIssue{RequestID: "finance-http-issue", ExpectedRevision: "0", Amount: 5, MaxUses: 2, ExpiresAt: time.Now().Add(time.Hour), Label: "HTTP测试"})
	if err != nil {
		t.Fatal(err)
	}
	var id string
	if err := st.Pool.QueryRow(ctx, `SELECT id::text FROM redeem_codes WHERE code=$1`, code.Code).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Redeem(ctx, user.ID, code.Code); err != nil {
		t.Fatal(err)
	}
	for _, endpoint := range []struct{ method, path string }{
		{http.MethodGet, "/api/v1/admin/customers/" + user.PublicID + "/transactions"},
		{http.MethodGet, "/api/v1/admin/redeem-codes"},
		{http.MethodGet, "/api/v1/admin/redeem-codes/" + id + "/uses"},
		{http.MethodPost, "/api/v1/admin/redeem-codes/" + id + "/revoke"},
	} {
		if got := managementRequest(t, router, endpoint.method, endpoint.path, "", nil); got.Code != http.StatusUnauthorized {
			t.Fatalf("unauthenticated %s status=%d", endpoint.path, got.Code)
		}
		if got := managementRequest(t, router, endpoint.method, endpoint.path, userToken, nil); got.Code != http.StatusForbidden {
			t.Fatalf("non-admin %s status=%d", endpoint.path, got.Code)
		}
		got := managementRequest(t, router, endpoint.method, endpoint.path, adminToken, nil)
		if got.Code != http.StatusOK || got.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("admin %s status=%d body=%s", endpoint.path, got.Code, got.Body)
		}
		if strings.Contains(got.Body.String(), code.Code) {
			t.Fatal("management response leaked raw redemption code")
		}
	}
	ledger := managementRequest(t, router, http.MethodGet, "/api/v1/admin/customers/"+user.PublicID+"/transactions?page=1&pageSize=1", adminToken, nil)
	var decoded store.AdminCustomerLedger
	if err := json.Unmarshal(ledger.Body.Bytes(), &decoded); err != nil || decoded.Total != 1 || decoded.Balance != 5 || len(decoded.Items) != 1 {
		t.Fatalf("ledger body=%s err=%v", ledger.Body, err)
	}
	for _, path := range []string{
		"/api/v1/admin/customers/missing/transactions",
		"/api/v1/admin/redeem-codes/0/uses",
		"/api/v1/admin/redeem-codes/999999999/uses",
	} {
		if got := managementRequest(t, router, http.MethodGet, path, adminToken, nil); got.Code != http.StatusNotFound {
			t.Fatalf("missing %s status=%d", path, got.Code)
		}
	}
	if got := managementRequest(t, router, http.MethodGet, "/api/v1/admin/redeem-codes?status=invalid", adminToken, nil); got.Code != http.StatusBadRequest {
		t.Fatalf("invalid state status=%d", got.Code)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET status='frozen' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	if got := managementRequest(t, router, http.MethodGet, "/api/v1/admin/redeem-codes", adminToken, nil); got.Code == http.StatusOK {
		t.Fatal("frozen administrator can still read finance history")
	}
}
