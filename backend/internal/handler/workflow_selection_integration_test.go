package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
)

type workflowConfigurationHTTPRow struct {
	ModelID              string  `json:"modelId"`
	WorkflowID           string  `json:"workflowId"`
	PreferredExecutionID *string `json:"preferredExecutionId"`
	Revision             int64   `json:"revision"`
	Enabled              bool    `json:"enabled"`
	RecommendationRank   int     `json:"recommendationRank"`
	DisplayBadge         string  `json:"displayBadge"`
	DefaultDuration      int     `json:"defaultDuration"`
	DefaultResolution    string  `json:"defaultResolution"`
}

func workflowConfigurationHTTP(t *testing.T, router http.Handler, token, mode string) workflowConfigurationHTTPRow {
	t.Helper()
	result := managementRequest(t, router, http.MethodGet, "/api/v1/admin/model-configurations", token, nil)
	if result.Code != http.StatusOK {
		t.Fatalf("read workflow configuration: status=%d body=%s", result.Code, result.Body.String())
	}
	var payload struct {
		Items []workflowConfigurationHTTPRow `json:"items"`
	}
	if err := json.Unmarshal(result.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	for _, item := range payload.Items {
		if item.ModelID == "mdl_h3" && item.WorkflowID == mode {
			return item
		}
	}
	t.Fatal("seeded model configuration absent from administrator response")
	return workflowConfigurationHTTPRow{}
}

func TestWorkflowSelectionHTTPAuthorizationValidationCASAndAuditIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	if err := st.SeedBasics(ctx); err != nil {
		t.Fatal(err)
	}
	if err := st.SeedCreationCatalog(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE suppliers SET token_encrypted='isolated-configured-token',status='healthy' WHERE code='autodl'`); err != nil {
		t.Fatal(err)
	}
	admin, err := st.CreateUserWithWallet(ctx, "admin@workflow-selection.test", "unused", "Admin", "Admin", 0)
	if err != nil {
		t.Fatal(err)
	}
	creator, err := st.CreateUserWithWallet(ctx, "creator@workflow-selection.test", "unused", "Creator", "Creator", 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	cfg := config.Config{JWTSecret: "workflow-selection-http-integration-only", CORSOrigin: "*"}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	adminToken := deliveryTestToken(t, admin, cfg.JWTSecret)
	creatorToken := deliveryTestToken(t, creator, cfg.JWTSecret)
	const endpoint = "/api/v1/admin/model-configurations"
	const mode = "mode_multi_image"
	const execution = "exec_off_h3_multi_zm_u08"
	base := map[string]any{"modelId": "mdl_h3", "workflowId": mode}
	for _, scenario := range []struct {
		name, method, token string
		status              int
	}{
		{"anonymous_read", http.MethodGet, "", http.StatusUnauthorized},
		{"anonymous_write", http.MethodPut, "", http.StatusUnauthorized},
		{"creator_read", http.MethodGet, creatorToken, http.StatusForbidden},
		{"creator_write", http.MethodPut, creatorToken, http.StatusForbidden},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			result := managementRequest(t, router, scenario.method, endpoint, scenario.token, base)
			if result.Code != scenario.status {
				t.Fatalf("authorization status=%d want=%d body=%s", result.Code, scenario.status, result.Body.String())
			}
		})
	}
	initial := workflowConfigurationHTTP(t, router, adminToken, mode)
	if initial.PreferredExecutionID != nil || initial.Revision < 1 {
		t.Fatalf("existing policy did not expose AUTO and a usable revision: %+v", initial)
	}
	for _, scenario := range []struct {
		name string
		body map[string]any
	}{
		{"missing_revision", map[string]any{"preferredExecutionId": execution}},
		{"missing_auto_revision", map[string]any{"preferredExecutionId": nil}},
		{"invalid_type", map[string]any{"preferredExecutionId": []string{execution}, "expectedRevision": initial.Revision}},
		{"empty_id", map[string]any{"preferredExecutionId": " ", "expectedRevision": initial.Revision}},
		{"negative_revision", map[string]any{"preferredExecutionId": execution, "expectedRevision": -1}},
		{"missing_execution", map[string]any{"preferredExecutionId": "missing-execution", "expectedRevision": initial.Revision}},
	} {
		t.Run(scenario.name, func(t *testing.T) {
			body := map[string]any{"modelId": "mdl_h3", "workflowId": mode}
			for key, value := range scenario.body {
				body[key] = value
			}
			result := managementRequest(t, router, http.MethodPut, endpoint, adminToken, body)
			if result.Code != http.StatusBadRequest {
				t.Fatalf("invalid selection status=%d body=%s", result.Code, result.Body.String())
			}
			if current := workflowConfigurationHTTP(t, router, adminToken, mode); current.Revision != initial.Revision || current.PreferredExecutionID != nil {
				t.Fatalf("rejected write changed policy: %+v", current)
			}
		})
	}
	fixed := managementRequest(t, router, http.MethodPut, endpoint, adminToken, map[string]any{
		"modelId": "mdl_h3", "workflowId": mode, "preferredExecutionId": execution, "expectedRevision": initial.Revision,
	})
	if fixed.Code != http.StatusOK {
		t.Fatalf("explicit FIXED save status=%d body=%s", fixed.Code, fixed.Body.String())
	}
	selected := workflowConfigurationHTTP(t, router, adminToken, mode)
	if selected.PreferredExecutionID == nil || *selected.PreferredExecutionID != execution || selected.Revision != initial.Revision+1 {
		t.Fatalf("FIXED save/readback disagreed: %+v", selected)
	}
	legacy := managementRequest(t, router, http.MethodPut, endpoint, adminToken, map[string]any{
		"modelId": "mdl_h3", "workflowId": mode, "displayBadge": "保留工作流选择",
	})
	if legacy.Code != http.StatusOK {
		t.Fatalf("omitted selection update status=%d body=%s", legacy.Code, legacy.Body.String())
	}
	preserved := workflowConfigurationHTTP(t, router, adminToken, mode)
	if preserved.PreferredExecutionID == nil || *preserved.PreferredExecutionID != execution || !preserved.Enabled ||
		preserved.DefaultDuration != selected.DefaultDuration || preserved.DefaultResolution != selected.DefaultResolution || preserved.DisplayBadge != "保留工作流选择" {
		t.Fatalf("partial old-client update cleared existing fields: %+v", preserved)
	}
	stale := managementRequest(t, router, http.MethodPut, endpoint, adminToken, map[string]any{
		"modelId": "mdl_h3", "workflowId": mode, "preferredExecutionId": nil, "expectedRevision": initial.Revision,
	})
	if stale.Code != http.StatusConflict {
		t.Fatalf("stale explicit selection status=%d body=%s", stale.Code, stale.Body.String())
	}
	cleared := managementRequest(t, router, http.MethodPut, endpoint, adminToken, map[string]any{
		"modelId": "mdl_h3", "workflowId": mode, "preferredExecutionId": nil, "expectedRevision": preserved.Revision,
	})
	if cleared.Code != http.StatusOK {
		t.Fatalf("explicit AUTO save status=%d body=%s", cleared.Code, cleared.Body.String())
	}
	automatic := workflowConfigurationHTTP(t, router, adminToken, mode)
	if automatic.PreferredExecutionID != nil || automatic.Revision != preserved.Revision+1 {
		t.Fatalf("explicit null did not clear FIXED selection: %+v", automatic)
	}
	var auditCount int
	var details []byte
	if err := st.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM admin_audit_logs WHERE action='model_configuration.upsert' AND target_id='mdl_h3'`).Scan(&auditCount); err != nil {
		t.Fatal(err)
	}
	if err := st.Pool.QueryRow(ctx, `SELECT details FROM admin_audit_logs WHERE action='model_configuration.upsert' AND target_id='mdl_h3' ORDER BY id DESC LIMIT 1`).Scan(&details); err != nil {
		t.Fatal(err)
	}
	var audit map[string]any
	if err := json.Unmarshal(details, &audit); err != nil || auditCount != 3 || audit["routingMode"] != "auto" || audit["preferredExecutionId"] != nil || audit["expectedRevision"] != float64(preserved.Revision) || audit["revision"] != float64(automatic.Revision) {
		t.Fatalf("selection audit lost AUTO/revision evidence or logged rejected writes: count=%d details=%s err=%v", auditCount, details, err)
	}
	var tasks, orders, entries int
	var balance float64
	if err := st.Pool.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM generation_tasks),(SELECT COUNT(*) FROM consumption_orders),(SELECT COUNT(*) FROM wallet_ledger),(SELECT balance::float8 FROM wallets WHERE user_id=$1)`, creator.ID).Scan(&tasks, &orders, &entries, &balance); err != nil || tasks != 0 || orders != 0 || entries != 0 || balance != 10 {
		t.Fatalf("administrator selection generated business activity: tasks=%d orders=%d entries=%d balance=%v err=%v", tasks, orders, entries, balance, err)
	}
}
