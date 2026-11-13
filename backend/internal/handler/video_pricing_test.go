package handler

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/store"
)

func TestVideoPriceChangeRequiresFreshUserConfirmation(t *testing.T) {
	for _, err := range []error{store.ErrVideoPriceChanged, fmt.Errorf("submit: %w", store.ErrVideoPriceChanged)} {
		status, code, message := clientCreationError(err)
		if status != http.StatusConflict || code != "PRICE_CHANGED" || message != store.ErrVideoPriceChanged.Error() {
			t.Fatalf("unexpected video price-change contract: %d %s %s", status, code, message)
		}
	}
}

func TestVideoPricingRejectsNonAdminsBeforeStoreAccess(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, role := range []string{"", "user"} {
		for _, method := range []string{http.MethodGet, http.MethodPut} {
			t.Run(role+method, func(t *testing.T) {
				router := gin.New()
				router.Use(func(c *gin.Context) {
					if role != "" {
						c.Set(middleware.ContextUser, &store.User{ID: 1, Role: role})
					}
				})
				h := &AdminHandler{}
				router.GET("/video-pricing", middleware.RequireAdmin(), h.GetVideoPricing)
				router.PUT("/video-pricing", middleware.RequireAdmin(), h.SaveVideoPricing)
				recorder := httptest.NewRecorder()
				router.ServeHTTP(recorder, httptest.NewRequest(method, "/video-pricing", nil))
				if recorder.Code != http.StatusForbidden {
					t.Fatalf("non-admin reached pricing store: status=%d", recorder.Code)
				}
			})
		}
	}
}
