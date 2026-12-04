package middleware

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"strconv"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/redis/go-redis/v9"
	"github.com/sbu2video/backend/internal/response"
)

// RateCounter atomically increments a rate-limit bucket and returns the current
// count and remaining TTL in milliseconds.
type RateCounter interface {
	Increment(ctx context.Context, key string, window time.Duration) (count int64, ttl time.Duration, err error)
}

var rateLimitScript = redis.NewScript(`
local current = redis.call("INCR", KEYS[1])
if current == 1 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
end
local pttl = redis.call("PTTL", KEYS[1])
if pttl < 0 then
  redis.call("PEXPIRE", KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return {current, pttl}
`)

type redisRateCounter struct {
	client *redis.Client
}

// NewRedisRateCounter wraps a Redis client as a fixed-window atomic RateCounter.
// Passing nil returns nil, causing RateLimit to act as a safe no-op.
func NewRedisRateCounter(client *redis.Client) RateCounter {
	if client == nil {
		return nil
	}
	return &redisRateCounter{client: client}
}

func (r *redisRateCounter) Increment(ctx context.Context, key string, window time.Duration) (int64, time.Duration, error) {
	res, err := rateLimitScript.Run(ctx, r.client, []string{key}, window.Milliseconds()).Slice()
	if err != nil {
		return 0, 0, err
	}
	if len(res) != 2 {
		return 0, 0, fmt.Errorf("unexpected rate limit script result length %d", len(res))
	}
	count, ok1 := res[0].(int64)
	pttl, ok2 := res[1].(int64)
	if !ok1 || !ok2 {
		return 0, 0, fmt.Errorf("unexpected rate limit script result types")
	}
	return count, time.Duration(pttl) * time.Millisecond, nil
}

// RateLimitByIP limits requests per client IP address for a named scope.
func RateLimitByIP(counter RateCounter, scope string, limit int64, window time.Duration) gin.HandlerFunc {
	return RateLimit(counter, scope, limit, window, func(c *gin.Context) string {
		return "ip:" + c.ClientIP()
	})
}

// RateLimitByUser limits authenticated requests per user ID (fallback to IP).
func RateLimitByUser(counter RateCounter, scope string, limit int64, window time.Duration) gin.HandlerFunc {
	return RateLimit(counter, scope, limit, window, func(c *gin.Context) string {
		if uid := CurrentUserID(c); uid > 0 {
			return fmt.Sprintf("u:%d", uid)
		}
		return "ip:" + c.ClientIP()
	})
}

// RateLimit enforces a fixed-window request quota. When counter is nil, or when
// the backing store is temporarily unreachable, requests fail open with a log.
func RateLimit(counter RateCounter, scope string, limit int64, window time.Duration, keyFn func(*gin.Context) string) gin.HandlerFunc {
	if counter == nil || limit <= 0 || window <= 0 {
		return func(c *gin.Context) { c.Next() }
	}
	return func(c *gin.Context) {
		key := fmt.Sprintf("s2v:rl:%s:%s", scope, keyFn(c))
		ctx, cancel := context.WithTimeout(c.Request.Context(), 500*time.Millisecond)
		count, ttl, err := counter.Increment(ctx, key, window)
		cancel()
		if err != nil {
			log.Printf("rate limit %s degraded (fail-open): %v", scope, err)
			c.Next()
			return
		}
		if count > limit {
			retryAfter := int(ttl.Seconds())
			if retryAfter < 1 {
				retryAfter = 1
			}
			c.Header("Retry-After", strconv.Itoa(retryAfter))
			response.Fail(c, http.StatusTooManyRequests, "RATE_LIMITED", "请求过于频繁，请稍后重试")
			return
		}
		c.Next()
	}
}
