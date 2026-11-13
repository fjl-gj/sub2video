package handler_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

func TestProfileUpdatesOnlyCurrentDisplayNameIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cfg := config.Config{JWTSecret: "profile-isolated-test", CORSOrigin: "*", AccessTokenTTL: time.Hour, RefreshTokenTTL: 24 * time.Hour}
	svc := auth.NewService(st, cfg)
	hash, err := svc.HashPassword("Profile-test-password!")
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUserWithWallet(ctx, "profile@profile.test", hash, "原昵称", "原工作空间", 12.34)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "other@profile.test", hash, "其他用户", "其他空间", 56.78)
	if err != nil {
		t.Fatal(err)
	}
	pair, _, err := svc.Login(ctx, user.Email, "Profile-test-password!")
	if err != nil {
		t.Fatal(err)
	}
	var tokensBefore string
	if err := st.Pool.QueryRow(ctx, `SELECT jsonb_agg(to_jsonb(r) ORDER BY id)::text FROM refresh_tokens r WHERE user_id=$1`, user.ID).Scan(&tokensBefore); err != nil {
		t.Fatal(err)
	}
	router := server.NewRouter(cfg, st, svc, nil)
	if res := managementRequest(t, router, http.MethodPatch, "/api/v1/auth/me", "", map[string]any{"displayName": "未授权"}); res.Code != 401 {
		t.Fatalf("anonymous profile write returned %d", res.Code)
	}
	for _, body := range []map[string]any{
		{"displayName": "林默", "role": "admin"},
		{"displayName": "林默", "email": other.Email},
		{"displayName": "林默", "id": other.PublicID},
		{"displayName": "\u3000"},
		{"displayName": strings.Repeat("镜", 65)},
		{"displayName": "林\n默"},
	} {
		if res := managementRequest(t, router, http.MethodPatch, "/api/v1/auth/me", pair.AccessToken, body); res.Code != 400 {
			t.Fatalf("invalid profile write returned %d: %s", res.Code, res.Body.String())
		}
	}
	res := managementRequest(t, router, http.MethodPatch, "/api/v1/auth/me", pair.AccessToken, map[string]any{"displayName": "\u3000 新昵称 🎬 \u00a0"})
	if res.Code != 200 {
		t.Fatalf("profile save returned %d: %s", res.Code, res.Body.String())
	}
	var profile map[string]any
	if err := json.Unmarshal(res.Body.Bytes(), &profile); err != nil {
		t.Fatal(err)
	}
	createdAt, _ := profile["createdAt"].(string)
	if len(profile) != 4 || profile["id"] != user.PublicID || profile["email"] != user.Email || profile["displayName"] != "新昵称 🎬" || createdAt == "" {
		t.Fatalf("unexpected public profile fields: %v", profile)
	}
	updated, err := st.GetUserByID(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.DisplayName != "新昵称 🎬" || updated.Email != user.Email || updated.PasswordHash != user.PasswordHash || updated.Role != user.Role || updated.Status != user.Status || updated.TokenVersion != user.TokenVersion || !updated.CreatedAt.Equal(user.CreatedAt) {
		t.Fatal("profile save changed identity fields beyond the display name")
	}
	balance, err := st.GetBalance(ctx, user.ID)
	if err != nil || balance != 12.34 {
		t.Fatalf("profile save changed balance: %v, %v", balance, err)
	}
	workspace, err := st.GetWorkspaceName(ctx, user.ID)
	if err != nil || workspace != "原工作空间" {
		t.Fatalf("profile save changed workspace: %q, %v", workspace, err)
	}
	var tokensAfter string
	if err := st.Pool.QueryRow(ctx, `SELECT jsonb_agg(to_jsonb(r) ORDER BY id)::text FROM refresh_tokens r WHERE user_id=$1`, user.ID).Scan(&tokensAfter); err != nil || tokensAfter != tokensBefore {
		t.Fatalf("profile save changed credential records: %v", err)
	}
	unchanged, err := st.GetUserByID(ctx, other.ID)
	if err != nil || unchanged.DisplayName != other.DisplayName || unchanged.PasswordHash != other.PasswordHash || !unchanged.UpdatedAt.Equal(other.UpdatedAt) {
		t.Fatal("profile save changed another account")
	}
	me := managementRequest(t, router, http.MethodGet, "/api/v1/auth/me", pair.AccessToken, nil)
	if me.Code != 200 || !strings.Contains(me.Body.String(), "新昵称 🎬") {
		t.Fatalf("existing token or persisted profile failed: %d %s", me.Code, me.Body.String())
	}
	if _, err := st.UpdateProfile(ctx, user.ID, user.TokenVersion+1, "不应保存"); !errors.Is(err, store.ErrAuthStateChanged) {
		t.Fatalf("wrong identity version was not rejected: %v", err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET status='frozen' WHERE id=$1`, user.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := st.UpdateProfile(ctx, user.ID, user.TokenVersion, "不应保存"); !errors.Is(err, store.ErrAuthStateChanged) {
		t.Fatalf("frozen identity was not rejected: %v", err)
	}
}
