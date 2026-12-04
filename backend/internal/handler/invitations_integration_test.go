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
	"github.com/sbu2video/backend/internal/mail"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

type invitationTestMailer struct{ sent, verified int }

func (m *invitationTestMailer) SendVerifyCode(context.Context, string, string) error {
	m.sent++
	return nil
}
func (m *invitationTestMailer) VerifyCode(_ context.Context, _, code string) error {
	m.verified++
	if code != "123456" {
		return mail.ErrInvalidVerifyCode
	}
	return nil
}
func (*invitationTestMailer) SendPasswordReset(context.Context, string, string, string) error {
	return nil
}
func (*invitationTestMailer) VerifyResetToken(context.Context, string, string, int) error {
	return nil
}
func (*invitationTestMailer) Configured(context.Context) bool { return true }

// Uses only the existing isolated test database helper. Mail delivery is fake;
// no production account, SMTP, provider, worker or paid generation is contacted.
func TestInvitationHTTPRegistrationAndOwnershipIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cfg := config.Config{JWTSecret: "invitation-http-isolated-test", CORSOrigin: "*", AccessTokenTTL: time.Hour, RefreshTokenTTL: 24 * time.Hour}
	svc := auth.NewService(st, cfg)
	mailer := &invitationTestMailer{}
	svc.Mail = mailer
	hash, err := svc.HashPassword("Invitation-test-password!")
	if err != nil {
		t.Fatal(err)
	}
	admin, err := st.CreateUserWithWallet(ctx, "admin@invitation.test", hash, "Admin", "Admin", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	admin.Role = "admin"
	if err := st.SetSettings(ctx, map[string]string{"registration_enabled": "true", "email_verify_enabled": "true", "initial_balance": "99"}); err != nil {
		t.Fatal(err)
	}
	router := server.NewRouter(cfg, st, svc, nil)
	adminToken := deliveryTestToken(t, admin, cfg.JWTSecret)
	call := func(method, path, token string, body any, status int) *httptest.ResponseRecorder {
		t.Helper()
		res := managementRequest(t, router, method, path, token, body)
		if res.Code != status {
			t.Fatalf("%s %s status=%d want=%d body=%s", method, path, res.Code, status, res.Body)
		}
		return res
	}
	policy := store.InvitationPolicy{Required: true, UserInvitesEnabled: true, UserInviteLimit: 2, UserInviteCredit: 1.25, UserInviteDays: 7}
	call("PUT", "/api/v1/admin/invitation-settings", adminToken, policy, 200)
	settings := call("GET", "/api/v1/settings/public", "", nil, 200)
	if !strings.Contains(settings.Body.String(), `"invitationRequired":true`) || !strings.Contains(settings.Body.String(), `"userInvitesEnabled":true`) {
		t.Fatalf("missing public invitation flags: %s", settings.Body)
	}
	created := call("POST", "/api/v1/admin/invitations", adminToken, map[string]any{
		"label": "private beta", "maxUses": 2, "credit": 3.5, "expiresAt": time.Now().Add(24 * time.Hour),
	}, 201)
	var issued store.IssuedInvitation
	if err := json.Unmarshal(created.Body.Bytes(), &issued); err != nil || issued.Code == "" || issued.Invitation.ID == "" {
		t.Fatalf("invalid created invitation: err=%v body=%s", err, created.Body)
	}
	list := call("GET", "/api/v1/admin/invitations", adminToken, nil, 200)
	if strings.Contains(list.Body.String(), issued.Code) || strings.Contains(list.Body.String(), `"code":`) {
		t.Fatal("list leaked a reusable raw invitation code")
	}
	call("POST", "/api/v1/auth/send-verify-code", "", map[string]any{"email": "invited@invitation.test"}, 400)
	if mailer.sent != 0 {
		t.Fatal("mail was sent before invitation validation")
	}
	call("POST", "/api/v1/auth/send-verify-code", "", map[string]any{"email": "invited@invitation.test", "inviteCode": issued.Code}, 200)
	if mailer.sent != 1 {
		t.Fatal("expected one verification send")
	}
	uses := call("GET", "/api/v1/admin/invitations/"+issued.Invitation.ID+"/uses", adminToken, nil, 200)
	if !strings.Contains(uses.Body.String(), `"total":0`) {
		t.Fatal("verification send consumed an invitation")
	}
	input := map[string]any{"email": "Invited@invitation.test", "password": "Invitation-test-password!", "displayName": "Invited", "inviteCode": issued.Code}
	call("POST", "/api/v1/auth/register", "", input, 400)
	input["verifyCode"] = "123456"
	registered := call("POST", "/api/v1/auth/register", "", input, 201)
	var account struct {
		Token auth.TokenPair `json:"token"`
		User  struct {
			Balance float64 `json:"balance"`
		} `json:"user"`
	}
	if err := json.Unmarshal(registered.Body.Bytes(), &account); err != nil {
		t.Fatal(err)
	}
	if account.User.Balance != 3.5 || account.Token.AccessToken == "" {
		t.Fatalf("invited credit must replace initial balance: %s", registered.Body)
	}
	call("POST", "/api/v1/auth/register", "", input, 409)
	call("GET", "/api/v1/admin/invitations", account.Token.AccessToken, nil, 403)
	call("POST", "/api/v1/client/invitations", account.Token.AccessToken, map[string]any{"label": "friend", "credit": 999}, 400)
	friendCreated := call("POST", "/api/v1/client/invitations", account.Token.AccessToken, map[string]any{"label": "friend"}, 201)
	var friend store.IssuedInvitation
	if err := json.Unmarshal(friendCreated.Body.Bytes(), &friend); err != nil {
		t.Fatal(err)
	}
	if friend.Invitation.MaxUses != 1 || friend.Invitation.Credit != 1.25 {
		t.Fatalf("personal invite ignored administrator allowance: %s", friendCreated.Body)
	}
	// A non-owner receives the same response as a nonexistent invitation.
	call("POST", "/api/v1/client/invitations/"+issued.Invitation.ID+"/revoke", account.Token.AccessToken, nil, http.StatusNotFound)
	call("GET", "/api/v1/client/invitations/"+issued.Invitation.ID+"/uses", account.Token.AccessToken, nil, http.StatusNotFound)
	call("POST", "/api/v1/client/invitations/"+friend.Invitation.ID+"/revoke", account.Token.AccessToken, nil, 200)
	call("POST", "/api/v1/auth/send-verify-code", "", map[string]any{"email": "friend@invitation.test", "inviteCode": friend.Code}, 400)
	// The global registration switch wins even when an invite is valid.
	if err := st.SetSetting(ctx, "registration_enabled", "false"); err != nil {
		t.Fatal(err)
	}
	call("POST", "/api/v1/auth/send-verify-code", "", map[string]any{"email": "second@invitation.test", "inviteCode": issued.Code}, http.StatusForbidden)
	input["email"] = "second@invitation.test"
	call("POST", "/api/v1/auth/register", "", input, http.StatusForbidden)

	t.Run("committed account recovers through login when session storage fails", func(t *testing.T) {
		if err := st.SetSetting(ctx, "registration_enabled", "true"); err != nil {
			t.Fatal(err)
		}
		// The trigger exists only in this test's isolated schema and rejects
		// session persistence after the account transaction has committed.
		if _, err := st.Pool.Exec(ctx, `CREATE FUNCTION fail_invitation_session() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'secret session database details'; END $$;
CREATE TRIGGER invitation_session_failure BEFORE INSERT ON refresh_tokens FOR EACH ROW EXECUTE FUNCTION fail_invitation_session()`); err != nil {
			t.Fatal(err)
		}
		defer st.Pool.Exec(ctx, `DROP TRIGGER IF EXISTS invitation_session_failure ON refresh_tokens`)
		input["email"] = "session-failure@invitation.test"
		failed := call("POST", "/api/v1/auth/register", "", input, http.StatusServiceUnavailable)
		if !strings.Contains(failed.Body.String(), "REGISTRATION_SESSION_UNAVAILABLE") || strings.Contains(failed.Body.String(), "secret session") {
			t.Fatalf("misleading committed-registration error: %s", failed.Body)
		}
		user, err := st.GetUserByEmail(ctx, "session-failure@invitation.test")
		if err != nil || user.EmailVerifiedAt == nil {
			t.Fatalf("account transaction was not committed: user=%v err=%v", user, err)
		}
		var used int
		if err := st.Pool.QueryRow(ctx, `SELECT used_count FROM invite_codes WHERE public_id=$1`, issued.Invitation.ID).Scan(&used); err != nil || used != 2 {
			t.Fatalf("invitation must be consumed exactly once: used=%d err=%v", used, err)
		}
		balance, err := st.GetBalance(ctx, user.ID)
		if err != nil || balance != 3.5 {
			t.Fatalf("committed credit missing: balance=%v err=%v", balance, err)
		}
		if _, err := st.Pool.Exec(ctx, `DROP TRIGGER invitation_session_failure ON refresh_tokens`); err != nil {
			t.Fatal(err)
		}
		call("POST", "/api/v1/auth/login", "", map[string]any{"email": input["email"], "password": input["password"]}, 200)
	})
}
