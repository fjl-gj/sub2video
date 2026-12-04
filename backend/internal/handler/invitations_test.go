package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/store"
)

func invitationUnitRequest(method, body string, handler gin.HandlerFunc) *httptest.ResponseRecorder {
	router := gin.New()
	router.Handle(method, "/", handler)
	req := httptest.NewRequest(method, "/", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	res := httptest.NewRecorder()
	router.ServeHTTP(res, req)
	return res
}

func TestPersonalInvitationRejectsCallerDefinedAllowances(t *testing.T) {
	h := &ClientHandler{}
	for _, body := range []string{
		`{"label":"friend","credit":100}`,
		`{"label":"friend","maxUses":100}`,
		`{"label":"friend","expiresAt":"2030-01-01T00:00:00Z"}`,
		`{"label":"friend","email":"invalid"}`,
		`{"label":"friend"} {"label":"extra"}`,
	} {
		res := invitationUnitRequest("POST", body, h.CreateInvitation)
		if res.Code != http.StatusBadRequest {
			t.Fatalf("body=%s status=%d response=%s", body, res.Code, res.Body)
		}
	}
}

func TestInvitationPolicyRequiresCompleteRequest(t *testing.T) {
	h := &AdminHandler{}
	for _, body := range []string{
		`{"required":false}`,
		`{"required":false,"userInvitesEnabled":true,"userInviteLimit":3,"userInviteCredit":0}`,
		`{"required":false,"userInvitesEnabled":true,"userInviteLimit":3,"userInviteCredit":0,"userInviteDays":7,"registration_enabled":true}`,
		`null`,
	} {
		res := invitationUnitRequest("PUT", body, h.UpdateInvitationSettings)
		if res.Code != http.StatusBadRequest {
			t.Fatalf("body=%s status=%d response=%s", body, res.Code, res.Body)
		}
	}
	res := invitationUnitRequest("POST", `{"label":"`+strings.Repeat("a", invitationBodyLimit)+`"}`, (&ClientHandler{}).CreateInvitation)
	if res.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized status=%d body=%s", res.Code, res.Body)
	}
}

func TestPublicAuthSettingsFailureReturnsUnavailable(t *testing.T) {
	pool, err := pgxpool.New(context.Background(), "postgres://unused:unused@127.0.0.1:1/unused")
	if err != nil {
		t.Fatal(err)
	}
	pool.Close()
	h := &AuthHandler{Store: store.New(pool)}
	res := invitationUnitRequest("GET", "", h.PublicSettings)
	if res.Code != http.StatusServiceUnavailable || strings.Contains(res.Body.String(), "registrationEnabled") {
		t.Fatalf("unavailable settings exposed open registration: status=%d body=%s", res.Code, res.Body)
	}
}

func TestRegistrationInvitationErrorsHaveStablePublicCodes(t *testing.T) {
	for _, tc := range []struct {
		err    error
		status int
		code   string
	}{
		{store.ErrInviteRequired, 400, "INVITATION_REQUIRED"},
		{store.ErrInviteInvalid, 400, "INVITATION_INVALID"},
		{store.ErrInviteForbidden, 403, "INVITATION_FORBIDDEN"},
		{store.ErrInviteLimit, 409, "INVITATION_LIMIT"},
		{store.ErrInviteDisabled, 403, "INVITATION_DISABLED"},
		{auth.ErrRegistrationClosed, 403, "REGISTRATION_CLOSED"},
		{auth.ErrEmailExists, 409, "EMAIL_EXISTS"},
		{auth.ErrRegistrationUnavailable, 503, "REGISTRATION_UNAVAILABLE"},
		{auth.ErrRegistrationSessionUnavailable, 503, "REGISTRATION_SESSION_UNAVAILABLE"},
	} {
		t.Run(tc.code, func(t *testing.T) {
			res := invitationUnitRequest("POST", "", func(c *gin.Context) {
				if !respondRegistrationError(c, errors.Join(tc.err, errors.New("secret database details"))) {
					t.Fatal("unmapped registration error")
				}
			})
			var payload struct {
				Code string `json:"code"`
			}
			if err := json.Unmarshal(res.Body.Bytes(), &payload); err != nil {
				t.Fatal(err)
			}
			if res.Code != tc.status || payload.Code != tc.code || strings.Contains(res.Body.String(), "secret database details") {
				t.Fatalf("status=%d body=%s", res.Code, res.Body)
			}
		})
	}
}
