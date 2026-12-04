package store

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryUserAuthCache struct {
	mu    sync.Mutex
	items map[int64]*User
}

func (m *memoryUserAuthCache) Get(_ context.Context, userID int64) (*User, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	u, ok := m.items[userID]
	if !ok {
		return nil, false
	}
	cp := *u
	return &cp, true
}

func (m *memoryUserAuthCache) Set(_ context.Context, user *User) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.items == nil {
		m.items = make(map[int64]*User)
	}
	cp := *user
	cp.PasswordHash = ""
	m.items[user.ID] = &cp
}

func (m *memoryUserAuthCache) Invalidate(_ context.Context, userID int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.items, userID)
}

func TestUserAuthCacheLookupAndInvalidation(t *testing.T) {
	cache := &memoryUserAuthCache{}
	st := &Store{AuthCache: cache}

	cache.Set(context.Background(), &User{
		ID:           42,
		PublicID:     "usr_42",
		Email:        "creator@example.com",
		PasswordHash: "$2a$10$secret-hash",
		DisplayName:  "Creator",
		Role:         "user",
		Status:       "active",
		TokenVersion: 3,
	})

	got, err := st.GetUserForAuthByID(context.Background(), 42)
	if err != nil {
		t.Fatalf("unexpected error on cache hit: %v", err)
	}
	if got.ID != 42 || got.TokenVersion != 3 || got.Role != "user" {
		t.Fatalf("unexpected cached user: %+v", got)
	}
	if got.PasswordHash != "" {
		t.Fatalf("cached auth user must never include PasswordHash")
	}

	st.InvalidateUserAuthCache(context.Background(), 42)
	if _, ok := cache.Get(context.Background(), 42); ok {
		t.Fatal("expected cache entry to be removed after InvalidateUserAuthCache")
	}
}

func TestCachedAuthUserPayloadOmitsPasswordHash(t *testing.T) {
	now := time.Now().UTC()
	raw, err := json.Marshal(cachedAuthUser{
		ID:           7,
		PublicID:     "usr_7",
		Email:        "u@example.com",
		DisplayName:  "User",
		Role:         "user",
		Status:       "active",
		TokenVersion: 1,
		CreatedAt:    now,
		UpdatedAt:    now,
	})
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}
	if strings.Contains(string(raw), "password") {
		t.Fatalf("cachedAuthUser JSON must never contain password fields: %s", raw)
	}
	if NewRedisUserAuthCache(nil, time.Second) != nil {
		t.Fatal("NewRedisUserAuthCache(nil) must return nil")
	}
}
