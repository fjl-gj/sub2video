package server

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
)

var sensitiveQueryKeys = map[string]bool{
	"access_token":  true,
	"refresh_token": true,
	"token":         true,
	"password":      true,
	"secret":        true,
	"code":          true,
}

// SanitizeRequestPath redacts sensitive query parameter values before logging.
func SanitizeRequestPath(rawPath string) string {
	idx := strings.IndexByte(rawPath, '?')
	if idx < 0 || idx == len(rawPath)-1 {
		return rawPath
	}
	base := rawPath[:idx]
	rawQuery := rawPath[idx+1:]
	parts := strings.Split(rawQuery, "&")
	changed := false
	for i, part := range parts {
		eq := strings.IndexByte(part, '=')
		key := part
		if eq >= 0 {
			key = part[:eq]
		}
		decodedKey, err := url.QueryUnescape(key)
		if err != nil {
			decodedKey = key
		}
		if sensitiveQueryKeys[strings.ToLower(strings.TrimSpace(decodedKey))] {
			parts[i] = key + "=[REDACTED]"
			changed = true
		}
	}
	if !changed {
		return rawPath
	}
	return base + "?" + strings.Join(parts, "&")
}

func sanitizedLogger() gin.HandlerFunc {
	return gin.LoggerWithFormatter(func(param gin.LogFormatterParams) string {
		path := SanitizeRequestPath(param.Path)
		return fmt.Sprintf("[GIN] %s | %3d | %13v | %15s | %-7s %q\n%s",
			param.TimeStamp.Format(time.RFC3339),
			param.StatusCode,
			param.Latency,
			param.ClientIP,
			param.Method,
			path,
			param.ErrorMessage,
		)
	})
}
