package handler_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func TestRefreshSingleUseAndPasswordVersionFenceIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cfg := config.Config{JWTSecret: "refresh-isolated-test", AccessTokenTTL: time.Hour, RefreshTokenTTL: 24 * time.Hour}
	svc := auth.NewService(st, cfg)
	password := "Original-password!"
	hash, err := svc.HashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	user, err := st.CreateUserWithWallet(ctx, "refresh@revocation.test", hash, "Refresh", "Refresh", 0)
	if err != nil {
		t.Fatal(err)
	}
	pair, _, err := svc.Login(ctx, user.Email, password)
	if err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan *auth.TokenPair, 8)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			next, err := svc.Refresh(ctx, pair.RefreshToken)
			if err != nil {
				results <- nil
			} else {
				results <- next
			}
		}()
	}
	close(start)
	wg.Wait()
	close(results)
	var rotated *auth.TokenPair
	success := 0
	for result := range results {
		if result != nil {
			success++
			rotated = result
		}
	}
	if success != 1 {
		t.Fatalf("same refresh token issued %d replacement sessions", success)
	}
	newHash, err := svc.HashPassword("Replacement-password!")
	if err != nil {
		t.Fatal(err)
	}
	if err := st.UpdatePasswordHash(ctx, user.ID, newHash); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Refresh(ctx, rotated.RefreshToken); err == nil {
		t.Fatal("password reset retained old refresh token")
	}
	if err := st.SaveRefreshTokenForVersion(ctx, user.ID, user.TokenVersion, "stale-token-must-not-be-persisted", time.Now().Add(time.Hour)); !errors.Is(err, store.ErrAuthStateChanged) {
		t.Fatalf("old identity version crossed issuance fence: %v", err)
	}
	if _, _, err := svc.Login(ctx, user.Email, password); err == nil {
		t.Fatal("old password remained usable")
	}
	if _, _, err := svc.Login(ctx, user.Email, "Replacement-password!"); err != nil {
		t.Fatal(err)
	}
}
