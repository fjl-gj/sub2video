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

func TestRedeemIssuanceHTTPReceiptsAndLateRequestsIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	cfg := config.Config{JWTSecret: "isolated-issuance-http", AccessTokenTTL: time.Hour}
	newUser := func(email, role string) *store.User {
		t.Helper()
		u, err := st.CreateUserWithWallet(ctx, email, "unused", role, role, 0)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := st.Pool.Exec(ctx, `UPDATE users SET role=$2 WHERE id=$1`, u.ID, role); err != nil {
			t.Fatal(err)
		}
		u.Role = role
		return u
	}
	admin := newUser("issuer@receipt.test", "admin")
	other := newUser("other-issuer@receipt.test", "admin")
	user := newUser("creator@receipt.test", "user")
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	token := deliveryTestToken(t, admin, cfg.JWTSecret)
	const stateURL = "/api/v1/admin/redeem-code-issuance"
	call := func(method, path string, body any, expected int) *httptest.ResponseRecorder {
		t.Helper()
		res := managementRequest(t, router, method, path, token, body)
		if res.Code != expected || res.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("%s %s status=%d body=%s", method, path, res.Code, res.Body)
		}
		return res
	}
	type state struct {
		Revision string `json:"revision"`
		Pending  *struct {
			RequestID string `json:"requestId"`
		} `json:"pending"`
	}
	readState := func(requestID string) state {
		t.Helper()
		res := call(http.MethodGet, stateURL+"?requestId="+requestID, nil, 200)
		var out state
		if err := json.Unmarshal(res.Body.Bytes(), &out); err != nil || out.Revision == "" {
			t.Fatalf("state=%s err=%v", res.Body, err)
		}
		return out
	}
	for _, credential := range []string{"", deliveryTestToken(t, user, cfg.JWTSecret)} {
		want := http.StatusUnauthorized
		if credential != "" {
			want = http.StatusForbidden
		}
		for _, route := range []struct{ method, path string }{{"GET", stateURL}, {"POST", stateURL + "/unauthorized-request/resolve"}, {"POST", "/api/v1/admin/redeem-codes"}} {
			if res := managementRequest(t, router, route.method, route.path, credential, nil); res.Code != want {
				t.Fatalf("permission %s=%d", route.path, res.Code)
			}
		}
	}
	initial := readState("")
	if initial.Revision != "0" || initial.Pending != nil {
		t.Fatalf("initial=%+v", initial)
	}
	terms := func(id, revision string) map[string]any {
		return map[string]any{"requestId": id, "expectedRevision": revision, "amount": 1.25, "maxUses": 1, "expiresAt": "2027-01-01T00:00:00Z", "label": "isolated delivery receipt"}
	}
	// Use a future expiry relative to the test host without changing retry terms.
	expires := time.Now().Add(time.Hour).UTC().Truncate(time.Second).Format(time.RFC3339)
	first := terms("receipt-first-request", "0")
	first["expiresAt"] = expires
	missingID := terms("", "0")
	missingID["expiresAt"] = expires
	call("POST", "/api/v1/admin/redeem-codes", missingID, 400)
	issued := call("POST", "/api/v1/admin/redeem-codes", first, 201)
	var original struct {
		Code     string `json:"code"`
		RecordID string `json:"recordId"`
	}
	if err := json.Unmarshal(issued.Body.Bytes(), &original); err != nil || original.Code == "" || original.RecordID == "" {
		t.Fatalf("missing original receipt: %s", issued.Body)
	}
	replayed := call("POST", "/api/v1/admin/redeem-codes", first, 200)
	if strings.Contains(replayed.Body.String(), original.Code) || !strings.Contains(replayed.Body.String(), `"alreadyIssued":true`) {
		t.Fatal("replay exposed bearer code or missed receipt", replayed.Body)
	}
	current := readState("receipt-first-request")
	if current.Pending == nil || current.Pending.RequestID != "receipt-first-request" {
		t.Fatalf("pending=%+v", current)
	}
	otherState := managementRequest(t, router, "GET", stateURL, deliveryTestToken(t, other, cfg.JWTSecret), nil)
	if strings.Contains(otherState.Body.String(), "receipt-first-request") {
		t.Fatal("another issuer saw this issuer's pending request")
	}
	next := terms("receipt-second-request", current.Revision)
	next["expiresAt"] = expires
	call("POST", "/api/v1/admin/redeem-codes", next, 409)
	resolve := func(id, revision, action string, expected int) *httptest.ResponseRecorder {
		return call("POST", stateURL+"/"+id+"/resolve", map[string]any{"expectedRevision": revision, "action": action}, expected)
	}
	resolve("receipt-first-request", "0", "confirm", 409)
	resolve("receipt-first-request", current.Revision, "confirm", 200)
	confirmed := readState("receipt-first-request")
	if confirmed.Pending != nil || confirmed.Revision == current.Revision {
		t.Fatalf("confirmation=%+v", confirmed)
	}
	next["expectedRevision"] = confirmed.Revision
	second := call("POST", "/api/v1/admin/redeem-codes", next, 201)
	var secondCode struct {
		Code string `json:"code"`
	}
	if err := json.Unmarshal(second.Body.Bytes(), &secondCode); err != nil || secondCode.Code == "" {
		t.Fatal("missing second code")
	}
	resolve("receipt-first-request", current.Revision, "confirm", 200)
	secondState := readState("receipt-second-request")
	if secondState.Pending == nil || secondState.Pending.RequestID != "receipt-second-request" {
		t.Fatal("late confirmation cleared another issuance")
	}
	resolve("receipt-second-request", secondState.Revision, "cancel", 200)
	closed := readState("receipt-second-request")
	resolve("receipt-late-request", closed.Revision, "cancel", 200)
	late := terms("receipt-late-request", closed.Revision)
	late["expiresAt"] = expires
	call("POST", "/api/v1/admin/redeem-codes", late, 409)
	late["requestId"] = "receipt-stale-device"
	call("POST", "/api/v1/admin/redeem-codes", late, 409)
	var issuedCount, revoked int
	var auditText string
	if err := st.Pool.QueryRow(ctx, `SELECT COUNT(*),COUNT(*) FILTER(WHERE revoked_at IS NOT NULL) FROM redeem_codes WHERE label='isolated delivery receipt'`).Scan(&issuedCount, &revoked); err != nil {
		t.Fatal(err)
	}
	if issuedCount != 2 || revoked != 1 {
		t.Fatalf("codes=%d revoked=%d", issuedCount, revoked)
	}
	if err := st.Pool.QueryRow(ctx, `SELECT COALESCE(string_agg(details::text,' '),'') FROM admin_audit_logs WHERE actor_user_id=$1`, admin.ID).Scan(&auditText); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(auditText, original.Code) || strings.Contains(auditText, secondCode.Code) {
		t.Fatal("audit exposed full code")
	}
}
