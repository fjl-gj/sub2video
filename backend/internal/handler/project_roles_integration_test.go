package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func TestProjectRolesHTTPContractIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	owner, err := st.CreateUserWithWallet(ctx, "owner@project-roles.test", "unused", "Owner", "Owner workspace", 100)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "other@project-roles.test", "unused", "Other", "Other workspace", 100)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.CreateProject(ctx, owner.ID, "角色接口", "", false)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{JWTSecret: "project-roles-integration-only", CORSOrigin: "*"}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	token, foreignToken := deliveryTestToken(t, owner, cfg.JWTSecret), deliveryTestToken(t, other, cfg.JWTSecret)
	path := "/api/v1/client/projects/" + project.ID + "/roles"
	decode := func(result *httptest.ResponseRecorder) store.ProjectRoles {
		t.Helper()
		var value store.ProjectRoles
		if err := json.Unmarshal(result.Body.Bytes(), &value); err != nil {
			t.Fatal(err)
		}
		return value
	}
	result := managementRequest(t, router, http.MethodGet, path, token, nil)
	if result.Code != http.StatusOK {
		t.Fatalf("initial read: %d %s", result.Code, result.Body.String())
	}
	if value := decode(result); value.Revision != 0 || value.Roles == nil || len(value.Roles) != 0 {
		t.Fatalf("initial profiles: %+v", value)
	}
	for _, method := range []string{http.MethodGet, http.MethodPut} {
		result = managementRequest(t, router, method, path, foreignToken, map[string]any{"expectedRevision": 0, "roles": []any{}})
		if result.Code != http.StatusNotFound {
			t.Fatalf("cross-user %s: %d %s", method, result.Code, result.Body.String())
		}
	}
	for _, tc := range []struct {
		name, raw string
		status    int
	}{
		{"missing roles", `{"expectedRevision":0}`, http.StatusBadRequest},
		{"missing revision", `{"roles":[]}`, http.StatusBadRequest},
		{"null roles", `{"expectedRevision":0,"roles":null}`, http.StatusBadRequest},
		{"negative revision", `{"expectedRevision":-1,"roles":[]}`, http.StatusBadRequest},
		{"unknown root field", `{"expectedRevision":0,"roles":[],"speaker":"S1"}`, http.StatusBadRequest},
		{"unknown role field", `{"expectedRevision":0,"roles":[{"id":"role_a","name":"林峰","speaker":"S1"}]}`, http.StatusBadRequest},
		{"trailing JSON", `{"expectedRevision":0,"roles":[]} {}`, http.StatusBadRequest},
		{"duplicate identities", `{"expectedRevision":0,"roles":[{"id":"role_a","name":"林峰"},{"id":"role_a","name":"刘猛"}]}`, http.StatusBadRequest},
		{"oversized body", `{"expectedRevision":0,"roles":[{"id":"role_a","name":"林峰","description":"` + strings.Repeat("x", store.MaxProjectRolesBodyBytes) + `"}]}`, http.StatusRequestEntityTooLarge},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPut, path, strings.NewReader(tc.raw))
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Authorization", "Bearer "+token)
			result := httptest.NewRecorder()
			router.ServeHTTP(result, request)
			if result.Code != tc.status {
				t.Fatalf("status=%d want=%d body=%s", result.Code, tc.status, result.Body.String())
			}
			value, err := st.GetProjectRoles(ctx, owner.ID, project.ID)
			if err != nil || value.Revision != 0 || len(value.Roles) != 0 {
				t.Fatalf("invalid request changed profiles: %+v %v", value, err)
			}
		})
	}
	profile := store.ProjectRole{ID: "role_linfeng", Name: "林峰", Description: "黄黑骑手服", VoiceDescription: "沉稳青年男声"}
	result = managementRequest(t, router, http.MethodPut, path, token, map[string]any{"expectedRevision": 0, "roles": []store.ProjectRole{profile}})
	if result.Code != http.StatusOK {
		t.Fatalf("save profile without uploaded audio: %d %s", result.Code, result.Body.String())
	}
	if value := decode(result); value.ProjectID != project.ID || value.Revision != 1 || len(value.Roles) != 1 || value.Roles[0].VoiceDescription != profile.VoiceDescription || value.Roles[0].ImageSources == nil {
		t.Fatalf("saved profile: %+v", value)
	}
	result = managementRequest(t, router, http.MethodPut, path, token, map[string]any{"expectedRevision": 0, "roles": []any{}})
	if result.Code != http.StatusConflict || !strings.Contains(result.Body.String(), "PROJECT_ROLES_CONFLICT") {
		t.Fatalf("stale save: %d %s", result.Code, result.Body.String())
	}
	result = managementRequest(t, router, http.MethodGet, path, token, nil)
	if result.Code != http.StatusOK || decode(result).Roles[0].ID != profile.ID {
		t.Fatalf("read persisted identity: %d %s", result.Code, result.Body.String())
	}
	result = managementRequest(t, router, http.MethodPut, path, token, map[string]any{"expectedRevision": 1, "roles": []any{}})
	if result.Code != http.StatusOK || decode(result).Revision != 2 || len(decode(result).Roles) != 0 {
		t.Fatalf("explicit clear: %d %s", result.Code, result.Body.String())
	}
}
