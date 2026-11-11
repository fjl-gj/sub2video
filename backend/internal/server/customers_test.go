package server

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func TestCustomerRoutesRequireAuthentication(t *testing.T) {
	cfg := config.Config{JWTSecret: "customers-router-test", CORSOrigin: "*"}
	st := &store.Store{}
	router := NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	found := false
	for _, route := range router.Routes() {
		if route.Path != "/api/v1/admin/customers" {
			continue
		}
		if route.Method == http.MethodGet {
			found = true
		}
	}
	if !found {
		t.Fatal("customer list route is not registered")
	}
	for _, endpoint := range []struct{ method, path string }{{http.MethodGet, "/api/v1/admin/customers"}, {http.MethodPost, "/api/v1/admin/customers"}, {http.MethodPatch, "/api/v1/admin/customers/u_test"}, {http.MethodPost, "/api/v1/admin/customers/u_test/reset-password"}, {http.MethodPost, "/api/v1/admin/redeem-codes"}} {
		for _, token := range []string{"", "invalid-token"} {
			req := httptest.NewRequest(endpoint.method, endpoint.path, nil)
			if token != "" {
				req.Header.Set("Authorization", "Bearer "+token)
			}
			response := httptest.NewRecorder()
			router.ServeHTTP(response, req)
			if response.Code != http.StatusUnauthorized {
				t.Fatalf("unauthenticated customer list status=%d want=%d", response.Code, http.StatusUnauthorized)
			}
		}
	}
}
