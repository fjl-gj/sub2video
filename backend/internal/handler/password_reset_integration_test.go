package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"
	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/mail"
	"github.com/sbu2video/backend/internal/server"
	"github.com/sbu2video/backend/internal/store"
)

type passwordResetFixture struct {
	store  *store.Store
	redis  *redis.Client
	auth   *auth.Service
	router http.Handler
	user   *store.User
	token  string
	key    string
}

func newPasswordResetFixture(t *testing.T, legacy bool) *passwordResetFixture {
	t.Helper()
	st := deliveryIntegrationStore(t)
	options, err := redis.ParseURL(os.Getenv("SUB2VIDEO_TEST_REDIS_URL"))
	if err != nil {
		t.Fatal("requires isolated test Redis URL")
	}
	rdb := redis.NewClient(options)
	ctx := context.Background()
	if err := rdb.Ping(ctx).Err(); err != nil {
		t.Fatal("isolated Redis unavailable")
	}
	cfg := config.Config{JWTSecret: "password-reset-isolated-test", CORSOrigin: "*", AccessTokenTTL: time.Hour, RefreshTokenTTL: time.Hour}
	svc := auth.NewService(st, cfg)
	mailSvc := &mail.Service{Store: st, Redis: rdb}
	svc.Mail = mailSvc
	hash, err := svc.HashPassword("Original-password!")
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUserWithWallet(ctx, store.NewUploadID()+"@reset.test", hash, "Reset", "Reset", 0)
	if err != nil {
		t.Fatal(err)
	}
	f := &passwordResetFixture{store: st, redis: rdb, auth: svc, router: server.NewRouter(cfg, st, svc, mailSvc), user: user, token: "isolated-reset-token", key: "password_reset:" + user.Email}
	data := mail.ResetTokenData{Token: f.token, CreatedAt: time.Now()}
	if !legacy {
		data.TokenVersion = &user.TokenVersion
	}
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	if err := rdb.Set(ctx, f.key, raw, 10*time.Minute).Err(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := rdb.Del(context.Background(), f.key).Err(); err != nil {
			t.Errorf("clean test reset token: %v", err)
		}
		_ = rdb.Close()
	})
	return f
}

func (f *passwordResetFixture) reset(password, token string) *httptest.ResponseRecorder {
	raw, _ := json.Marshal(map[string]string{"email": f.user.Email, "token": token, "newPassword": password})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/auth/reset-password", strings.NewReader(string(raw)))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	f.router.ServeHTTP(w, req)
	return w
}

func TestPasswordResetRejectsInputWithoutUsingLinkIntegration(t *testing.T) {
	f := newPasswordResetFixture(t, false)
	for _, password := range []string{strings.Repeat("a", 73), strings.Repeat("密", 25), "short"} {
		if got := f.reset(password, f.token); got.Code != http.StatusBadRequest {
			t.Fatalf("invalid password status = %d", got.Code)
		}
	}
	if got := f.reset("Replacement-password!", "wrong-token"); got.Code != http.StatusBadRequest {
		t.Fatalf("wrong token status = %d", got.Code)
	}
	if got := f.reset("Replacement-password!", f.token); got.Code != http.StatusOK {
		t.Fatalf("original link no longer works: %d %s", got.Code, got.Body.String())
	}
}

func TestPasswordResetDatabaseFailureRetainsLinkIntegration(t *testing.T) {
	f := newPasswordResetFixture(t, false)
	ctx := context.Background()
	oldSession, _, err := f.auth.Login(ctx, f.user.Email, "Original-password!")
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.store.Pool.Exec(ctx, `CREATE FUNCTION reject_reset_test() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'isolated reset write failure'; END $$;
CREATE TRIGGER reject_reset_test BEFORE UPDATE ON refresh_tokens FOR EACH ROW EXECUTE FUNCTION reject_reset_test()`)
	if err != nil {
		t.Fatal(err)
	}
	if got := f.reset("Replacement-password!", f.token); got.Code != http.StatusServiceUnavailable {
		t.Fatalf("database failure status = %d", got.Code)
	}
	if _, _, err := f.auth.Login(ctx, f.user.Email, "Original-password!"); err != nil {
		t.Fatal("failed reset changed password")
	}
	unchanged, err := f.store.GetUserByEmail(ctx, f.user.Email)
	if err != nil || unchanged.TokenVersion != f.user.TokenVersion {
		t.Fatal("failed session revocation did not roll back the account version")
	}
	if _, err := f.store.Pool.Exec(ctx, `DROP TRIGGER reject_reset_test ON refresh_tokens`); err != nil {
		t.Fatal(err)
	}
	if got := f.reset("Replacement-password!", f.token); got.Code != http.StatusOK {
		t.Fatalf("retry after database recovery = %d", got.Code)
	}
	if _, err := f.auth.Refresh(ctx, oldSession.RefreshToken); err == nil {
		t.Fatal("reset retained old session")
	}
	request := httptest.NewRequest(http.MethodGet, "/api/v1/auth/me", nil)
	request.Header.Set("Authorization", "Bearer "+oldSession.AccessToken)
	response := httptest.NewRecorder()
	f.router.ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("reset retained old access token: %d", response.Code)
	}
	if got := f.reset("Different-password!", f.token); got.Code != http.StatusBadRequest {
		t.Fatalf("used link accepted again: %d", got.Code)
	}
}

func TestPasswordResetSingleCommitIntegration(t *testing.T) {
	f := newPasswordResetFixture(t, false)
	start := make(chan struct{})
	results := make(chan int, 2)
	var workers sync.WaitGroup
	for _, password := range []string{"First-password!", "Second-password!"} {
		workers.Add(1)
		go func(password string) {
			defer workers.Done()
			<-start
			results <- f.reset(password, f.token).Code
		}(password)
	}
	close(start)
	workers.Wait()
	close(results)
	successes := 0
	for status := range results {
		if status == http.StatusOK {
			successes++
		} else if status != http.StatusBadRequest {
			t.Fatalf("concurrent reset status = %d", status)
		}
	}
	user, err := f.store.GetUserByEmail(context.Background(), f.user.Email)
	if err != nil || successes != 1 || user.TokenVersion != f.user.TokenVersion+1 {
		t.Fatalf("expected one atomic reset, successes=%d err=%v", successes, err)
	}
	if got := f.reset("Third-password!", f.token); got.Code != http.StatusBadRequest {
		t.Fatal("reset link replayed after commit")
	}
}

func TestPasswordResetLinkInvalidAfterAdministratorChangeIntegration(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		f := newPasswordResetFixture(t, legacy)
		if legacy {
			if got := f.reset("Replacement-password!", f.token); got.Code != http.StatusBadRequest {
				t.Fatalf("unversioned link accepted: %d", got.Code)
			}
		}
		ctx := context.Background()
		hash, err := f.auth.HashPassword("Administrator-password!")
		if err != nil {
			t.Fatal(err)
		}
		if err := f.store.UpdatePasswordHash(ctx, f.user.ID, hash); err != nil {
			t.Fatal(err)
		}
		if got := f.reset("Replacement-password!", f.token); got.Code != http.StatusBadRequest {
			t.Fatalf("old link crossed admin reset: %d", got.Code)
		}
	}
}
