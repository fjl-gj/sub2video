package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func TestAllowsQueryAccessTokenWhitelist(t *testing.T) {
	allowed := []string{
		"/api/v1/client/uploads/:id",
		"/api/v1/client/assets/:assetId",
		"/api/v1/client/projects/:id/files/:fileId",
		"/api/v1/client/images/tasks/:id/result",
		"/api/v1/admin/tasks/:id/image",
	}
	for _, p := range allowed {
		if !AllowsQueryAccessToken(http.MethodGet, p) {
			t.Fatalf("expected GET %s to allow query access_token", p)
		}
		if AllowsQueryAccessToken(http.MethodPost, p) || AllowsQueryAccessToken(http.MethodDelete, p) {
			t.Fatalf("expected non-GET %s to reject query access_token", p)
		}
	}

	denied := []string{
		"/api/v1/auth/me",
		"/api/v1/client/tasks",
		"/api/v1/client/wallet",
		"/api/v1/client/wallet/redeem",
		"/api/v1/admin/customers",
		"/api/v1/admin/suppliers",
	}
	for _, p := range denied {
		if AllowsQueryAccessToken(http.MethodGet, p) {
			t.Fatalf("expected GET %s to reject query access_token", p)
		}
	}
}

func TestJWTAuthRejectsQueryTokenOnAPIEndpoint(t *testing.T) {
	gin.SetMode(gin.TestMode)
	cfg := config.Config{JWTSecret: "test-secret"}
	authSvc := auth.NewService(&store.Store{}, cfg)

	r := gin.New()
	r.GET("/api/v1/client/wallet", JWTAuth(authSvc, &store.Store{}), func(c *gin.Context) {
		c.Status(http.StatusOK)
	})
	r.GET("/api/v1/client/assets/:assetId", JWTAuth(authSvc, &store.Store{}), func(c *gin.Context) {
		c.Status(http.StatusOK)
	})

	// Query token on ordinary API endpoint must fail as UNAUTHORIZED (ignored).
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/v1/client/wallet?access_token=not-a-valid-jwt", nil)
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized || !contains(rec.Body.String(), "UNAUTHORIZED") {
		t.Fatalf("expected UNAUTHORIZED when query token is ignored on API endpoint, got %d %s", rec.Code, rec.Body.String())
	}

	// Query token on allowed media endpoint is read and reaches JWT validation (INVALID_TOKEN).
	recMedia := httptest.NewRecorder()
	reqMedia := httptest.NewRequest(http.MethodGet, "/api/v1/client/assets/ast_1?access_token=not-a-valid-jwt", nil)
	r.ServeHTTP(recMedia, reqMedia)
	if recMedia.Code != http.StatusUnauthorized || !contains(recMedia.Body.String(), "INVALID_TOKEN") {
		t.Fatalf("expected INVALID_TOKEN on media endpoint query token, got %d %s", recMedia.Code, recMedia.Body.String())
	}
}

func contains(s, sub string) bool {
	return len(s) >= len(sub) && (s == sub || indexOf(s, sub) >= 0)
}

func indexOf(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
