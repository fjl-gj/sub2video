package auth

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func TestRegistrationPolicyFailureClosesRegistration(t *testing.T) {
	// A closed pool fails before dialing: no external database is touched.
	pool, err := pgxpool.New(context.Background(), "postgres://unused:unused@127.0.0.1:1/unused")
	if err != nil {
		t.Fatal(err)
	}
	pool.Close()
	svc := NewService(store.New(pool), config.Config{})
	_, _, err = svc.Register(context.Background(), "creator@example.test", "valid-password", "Creator", "", "invitation")
	if !errors.Is(err, ErrRegistrationUnavailable) {
		t.Fatalf("settings error permitted registration: %v", err)
	}
	if err := svc.SendVerifyCode(context.Background(), "creator@example.test", "invitation"); !errors.Is(err, ErrRegistrationUnavailable) {
		t.Fatalf("settings error permitted verification: %v", err)
	}
}

func TestRegisterRejectsInvalidInputsBeforeStore(t *testing.T) {
	svc := NewService(nil, config.Config{})
	for _, tc := range []struct {
		email    string
		password string
		codes    []string
	}{
		{"", "valid-password", nil},
		{"creator@example.test", "short", nil},
		{"creator@example.test", strings.Repeat("x", 73), nil},
		{"creator@example.test", "valid-password", []string{"one", "two"}},
	} {
		if _, _, err := svc.Register(context.Background(), tc.email, tc.password, "Creator", "", tc.codes...); err == nil {
			t.Fatal("invalid registration input accepted")
		}
	}
}
