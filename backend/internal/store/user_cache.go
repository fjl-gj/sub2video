package store

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/redis/go-redis/v9"
)

// UserAuthCache caches non-secret user identity fields used on every
// authenticated request (status, role, token_version, display_name).
// Implementations must never persist password hashes and must fail open to PG.
type UserAuthCache interface {
	Get(ctx context.Context, userID int64) (*User, bool)
	Set(ctx context.Context, user *User)
	Invalidate(ctx context.Context, userID int64)
}

type cachedAuthUser struct {
	ID              int64      `json:"id"`
	PublicID        string     `json:"public_id"`
	Email           string     `json:"email"`
	DisplayName     string     `json:"display_name"`
	Role            string     `json:"role"`
	Status          string     `json:"status"`
	TokenVersion    int        `json:"token_version"`
	EmailVerifiedAt *time.Time `json:"email_verified_at,omitempty"`
	CreatedAt       time.Time  `json:"created_at"`
	UpdatedAt       time.Time  `json:"updated_at"`
}

type redisUserAuthCache struct {
	client *redis.Client
	ttl    time.Duration
}

// NewRedisUserAuthCache returns a short-TTL Redis cache for JWT auth lookups.
// Returning nil when client is nil keeps tests and DB-only mode transparent.
func NewRedisUserAuthCache(client *redis.Client, ttl time.Duration) UserAuthCache {
	if client == nil {
		return nil
	}
	if ttl <= 0 {
		ttl = 15 * time.Second
	}
	return &redisUserAuthCache{client: client, ttl: ttl}
}

func userAuthCacheKey(userID int64) string {
	return fmt.Sprintf("s2v:auth:user:%d", userID)
}

func (c *redisUserAuthCache) Get(ctx context.Context, userID int64) (*User, bool) {
	opCtx, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
	defer cancel()
	raw, err := c.client.Get(opCtx, userAuthCacheKey(userID)).Bytes()
	if err != nil || len(raw) == 0 {
		return nil, false
	}
	var item cachedAuthUser
	if err := json.Unmarshal(raw, &item); err != nil || item.ID != userID {
		return nil, false
	}
	return &User{
		ID:              item.ID,
		PublicID:        item.PublicID,
		Email:           item.Email,
		DisplayName:     item.DisplayName,
		Role:            item.Role,
		Status:          item.Status,
		TokenVersion:    item.TokenVersion,
		EmailVerifiedAt: item.EmailVerifiedAt,
		CreatedAt:       item.CreatedAt,
		UpdatedAt:       item.UpdatedAt,
	}, true
}

func (c *redisUserAuthCache) Set(ctx context.Context, user *User) {
	if user == nil || user.ID <= 0 {
		return
	}
	payload, err := json.Marshal(cachedAuthUser{
		ID:              user.ID,
		PublicID:        user.PublicID,
		Email:           user.Email,
		DisplayName:     user.DisplayName,
		Role:            user.Role,
		Status:          user.Status,
		TokenVersion:    user.TokenVersion,
		EmailVerifiedAt: user.EmailVerifiedAt,
		CreatedAt:       user.CreatedAt,
		UpdatedAt:       user.UpdatedAt,
	})
	if err != nil {
		return
	}
	opCtx, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
	defer cancel()
	_ = c.client.Set(opCtx, userAuthCacheKey(user.ID), payload, c.ttl).Err()
}

func (c *redisUserAuthCache) Invalidate(ctx context.Context, userID int64) {
	if userID <= 0 {
		return
	}
	opCtx, cancel := context.WithTimeout(ctx, 300*time.Millisecond)
	defer cancel()
	_ = c.client.Del(opCtx, userAuthCacheKey(userID)).Err()
}
