package handler

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/store"
)

func TestAdminCustomerDTOExposesOnlyCustomerListFields(t *testing.T) {
	created := time.Date(2026, 11, 10, 8, 30, 0, 0, time.UTC)
	raw, err := json.Marshal(adminCustomerDTO(store.AdminCustomer{
		ID: "u_customer", Email: "customer@example.test", DisplayName: "Customer",
		Role: "user", Status: "active", Balance: 12.5, TaskCount: 3, CreatedAt: created,
	}))
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"id": "u_customer", "email": "customer@example.test", "displayName": "Customer",
		"role": "user", "status": "active", "balance": 12.5,
		"taskCount": float64(3), "createdAt": "2026-11-10T08:30:00Z",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("customer list DTO differs: got=%v want=%v", got, want)
	}
}

func TestAdminCustomerListRejectsNonAdminsBeforeStoreAccess(t *testing.T) {
	gin.SetMode(gin.TestMode)
	for _, role := range []string{"", "user"} {
		t.Run("role="+role, func(t *testing.T) {
			router := gin.New()
			router.Use(func(c *gin.Context) {
				if role != "" {
					c.Set(middleware.ContextUser, &store.User{ID: 1, Role: role})
				}
			})
			router.GET("/customers", middleware.RequireAdmin(), (&AdminHandler{}).ListCustomers)
			response := httptest.NewRecorder()
			router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/customers", nil))
			if response.Code != http.StatusForbidden {
				t.Fatalf("status=%d want=%d body=%s", response.Code, http.StatusForbidden, response.Body)
			}
		})
	}
}
