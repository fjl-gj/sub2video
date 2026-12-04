package handler

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/mail"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/store"
)

type AdminHandler struct {
	Store *store.Store
	Cfg   config.Config
	Mail  *mail.Service
}

// adminPageQuery distinguishes the new server-paged contract from legacy
// callers that intentionally request the complete management catalog.
func adminPageQuery(c *gin.Context) (page, pageSize int, paged bool) {
	pageRaw, hasPage := c.GetQuery("page")
	pageSizeRaw, hasPageSize := c.GetQuery("pageSize")
	if !hasPage && !hasPageSize {
		return 0, 0, false
	}
	page, _ = strconv.Atoi(pageRaw)
	pageSize, _ = strconv.Atoi(pageSizeRaw)
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	return page, pageSize, true
}

func adminCSVQuery(value string) []string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	parts := strings.Split(value, ",")
	items := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			items = append(items, trimmed)
		}
	}
	return items
}

func (h *AdminHandler) audit(c *gin.Context, action, targetType, targetID string, details gin.H) {
	user := middleware.CurrentUser(c)
	if user == nil {
		return
	}
	if err := h.Store.AppendAdminAudit(c.Request.Context(), user.ID, action, targetType, targetID, map[string]any(details)); err != nil {
		_ = c.Error(fmt.Errorf("admin audit %s %s: %w", action, targetID, err))
	}
}

func stringValue(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}
