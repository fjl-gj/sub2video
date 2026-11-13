package handler

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/store"
)

func TestProfileRejectsInvalidPayloadBeforeStoreAccess(t *testing.T) {
	for _, body := range []string{
		`{}`, `null`, `{"displayName":null}`, `{"displayName":12}`,
		`{"displayName":"林默","role":"admin"}`, `{"displayName":"林默","email":"other@example.test"}`,
		`{"displayName":"林默"} {}`, `{"displayName":"林默"`,
	} {
		t.Run(body, func(t *testing.T) {
			router := gin.New()
			router.PATCH("/auth/me", func(c *gin.Context) {
				c.Set(middleware.ContextUser, &store.User{ID: 1})
				(&AuthHandler{}).UpdateProfile(c)
			})
			req := httptest.NewRequest(http.MethodPatch, "/auth/me", strings.NewReader(body))
			res := httptest.NewRecorder()
			router.ServeHTTP(res, req)
			if res.Code != http.StatusBadRequest {
				t.Fatalf("invalid payload returned %d: %s", res.Code, res.Body.String())
			}
		})
	}
}

func TestProfileRequiresCurrentUser(t *testing.T) {
	router := gin.New()
	router.PATCH("/auth/me", (&AuthHandler{}).UpdateProfile)
	res := httptest.NewRecorder()
	router.ServeHTTP(res, httptest.NewRequest(http.MethodPatch, "/auth/me", strings.NewReader(`{"displayName":"林默"}`)))
	if res.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated update returned %d", res.Code)
	}
}
