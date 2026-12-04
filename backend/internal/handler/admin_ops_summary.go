package handler

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

type opsDependencyStatus struct {
	DatabaseOK        bool   `json:"databaseOk"`
	RedisStatus       string `json:"redisStatus"`
	ObjectStorageOK   bool   `json:"objectStorageOk"`
	ObjectStorageType string `json:"objectStorageType"`
}

func opsNeedsAttention(summary store.OpsSummary, deps opsDependencyStatus) bool {
	if !deps.DatabaseOK {
		return true
	}
	if deps.RedisStatus == "down" {
		return true
	}
	return summary.ReviewRequiredTasks > 0 ||
		summary.WaitingDeliveryTasks > 0 ||
		summary.WaitingConfigTasks > 0 ||
		summary.UnhealthyExecutions > 0
}

func (h *AdminHandler) OpsSummary(c *gin.Context) {
	ctx := c.Request.Context()
	probeCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	deps := opsDependencyStatus{
		RedisStatus:       "unconfigured",
		ObjectStorageType: "none",
	}
	if h.Store != nil && h.Store.Pool != nil {
		deps.DatabaseOK = h.Store.Pool.Ping(probeCtx) == nil
	}
	if h.Mail != nil && h.Mail.Redis != nil {
		if h.Mail.Redis.Ping(probeCtx).Err() == nil {
			deps.RedisStatus = "ok"
		} else {
			deps.RedisStatus = "down"
		}
	}
	if h.Store != nil && deps.DatabaseOK {
		obj := h.Store.LoadObjectStore(probeCtx, h.Cfg)
		deps.ObjectStorageOK = obj.Configured()
		if provider := obj.Provider(); provider != "" {
			deps.ObjectStorageType = provider
		}
	}

	if !deps.DatabaseOK {
		response.OK(c, gin.H{
			"checkedAt":         time.Now().UTC(),
			"attentionRequired": true,
			"dependencies":      deps,
			"summary":           store.OpsSummary{},
		})
		return
	}

	summary, err := h.Store.GetOpsSummary(ctx)
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	response.OK(c, gin.H{
		"checkedAt":         time.Now().UTC(),
		"attentionRequired": opsNeedsAttention(summary, deps),
		"dependencies":      deps,
		"summary":           summary,
	})
}
