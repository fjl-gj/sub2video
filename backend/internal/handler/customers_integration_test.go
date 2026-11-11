package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func TestAdminCustomerListHTTPIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	create := func(email, name string, balance float64) *store.User {
		t.Helper()
		user, err := st.CreateUserWithWallet(ctx, email, "unused-customer-test-password", name, name, balance)
		if err != nil {
			t.Fatal(err)
		}
		return user
	}
	admin := create("admin@customers.test", "Admin", 90)
	bob := create("bob@customers.test", "Bob", 45)
	alice := create("alice@customers.test", "Alice 100%", 12.5)
	deleted := create("deleted@customers.test", "Deleted", 100)
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET role='admin',created_at='2026-11-01T00:00:00Z' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET status='frozen',created_at='2026-11-02T00:00:00Z' WHERE id=$1`, bob.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET created_at='2026-11-03T00:00:00Z' WHERE id=$1`, alice.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET deleted_at=NOW() WHERE id=$1`, deleted.ID); err != nil {
		t.Fatal(err)
	}
	for _, owner := range []int64{alice.ID, alice.ID, bob.ID} {
		if _, err := st.Pool.Exec(ctx, `INSERT INTO generation_tasks
  (public_id,user_id,title,workflow,status,duration_sec,resolution,cost)
VALUES ($1,$2,'Customer list fixture','文生视频','failed',5,'768P',0)`, store.NewTaskID(), owner); err != nil {
			t.Fatal(err)
		}
	}
	type dataState struct {
		Users, Tasks, Orders, Ledger int
		Balance                      float64
	}
	snapshot := func() dataState {
		t.Helper()
		var state dataState
		if err := st.Pool.QueryRow(ctx, `SELECT
  (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM generation_tasks),
  (SELECT COUNT(*) FROM consumption_orders), (SELECT COUNT(*) FROM wallet_ledger),
  (SELECT SUM(balance)::float8 FROM wallets)`).Scan(&state.Users, &state.Tasks, &state.Orders, &state.Ledger, &state.Balance); err != nil {
			t.Fatal(err)
		}
		return state
	}
	before := snapshot()
	cfg := config.Config{JWTSecret: "customers-integration-test", CORSOrigin: "*"}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	adminToken := deliveryTestToken(t, admin, cfg.JWTSecret)
	get := func(query, token string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/v1/admin/customers"+query, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res := httptest.NewRecorder()
		router.ServeHTTP(res, req)
		return res
	}
	for _, tc := range []struct {
		name, token string
		status      int
	}{
		{name: "anonymous", status: http.StatusUnauthorized},
		{name: "creator", token: deliveryTestToken(t, alice, cfg.JWTSecret), status: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if res := get("", tc.token); res.Code != tc.status {
				t.Fatalf("status=%d want=%d", res.Code, tc.status)
			}
		})
	}
	for _, tc := range []struct {
		name, query string
		page, size  int
		total       int
		ids         []string
	}{
		{name: "defaults and excludes deleted", page: 1, size: 20, total: 3, ids: []string{alice.PublicID, bob.PublicID, admin.PublicID}},
		{name: "second page", query: "?page=2&pageSize=1", page: 2, size: 1, total: 3, ids: []string{bob.PublicID}},
		{name: "pagination bounds", query: "?page=-1&pageSize=1000", page: 1, size: 100, total: 3, ids: []string{alice.PublicID, bob.PublicID, admin.PublicID}},
		{name: "case insensitive email", query: "?keyword=" + url.QueryEscape(" ALICE@CUSTOMERS.TEST "), page: 1, size: 20, total: 1, ids: []string{alice.PublicID}},
		{name: "display name and literal wildcard", query: "?keyword=" + url.QueryEscape("100%"), page: 1, size: 20, total: 1, ids: []string{alice.PublicID}},
		{name: "public ID", query: "?keyword=" + alice.PublicID, page: 1, size: 20, total: 1, ids: []string{alice.PublicID}},
		{name: "past last page", query: "?page=4&pageSize=1", page: 4, size: 1, total: 3, ids: []string{}},
		{name: "no matches", query: "?keyword=" + url.QueryEscape("' OR 1=1 --"), page: 1, size: 20, total: 0, ids: []string{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			res := get(tc.query, adminToken)
			if res.Code != http.StatusOK {
				t.Fatalf("status=%d want=200", res.Code)
			}
			if res.Header().Get("Cache-Control") != "private, no-store" {
				t.Fatal("customer data must not be cached")
			}
			var body struct {
				Items    []map[string]any `json:"items"`
				Total    int              `json:"total"`
				Page     int              `json:"page"`
				PageSize int              `json:"pageSize"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &body); err != nil {
				t.Fatal(err)
			}
			if body.Total != tc.total || body.Page != tc.page || body.PageSize != tc.size || body.Items == nil {
				t.Fatalf("pagination differs: total=%d page=%d pageSize=%d itemsNil=%t", body.Total, body.Page, body.PageSize, body.Items == nil)
			}
			ids := make([]string, 0, len(body.Items))
			for _, item := range body.Items {
				if len(item) != 8 {
					t.Fatalf("unexpected customer fields: %v", item)
				}
				id, ok := item["id"].(string)
				if !ok {
					t.Fatal("customer public ID missing")
				}
				ids = append(ids, id)
				if id == alice.PublicID && (item["balance"] != 12.5 || item["taskCount"] != float64(2)) {
					t.Fatalf("customer wallet or task count differs: %v", item)
				}
				if id == bob.PublicID && (item["status"] != "frozen" || item["taskCount"] != float64(1)) {
					t.Fatalf("frozen customer or task count differs: %v", item)
				}
				if id == admin.PublicID && (item["role"] != "admin" || item["taskCount"] != float64(0)) {
					t.Fatalf("admin role or zero-task account differs: %v", item)
				}
			}
			if !reflect.DeepEqual(ids, tc.ids) {
				t.Fatalf("customer IDs=%v want=%v", ids, tc.ids)
			}
		})
	}
	if after := snapshot(); after != before {
		t.Fatalf("customer reads changed account or financial data: before=%+v after=%+v", before, after)
	}
}
