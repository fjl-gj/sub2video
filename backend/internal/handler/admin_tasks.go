package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func (h *AdminHandler) ListTasks(c *gin.Context) {
	kind := c.Query("kind")
	if err := store.ValidateTaskKindFilter(kind); err != nil {
		response.Fail(c, http.StatusBadRequest, "INVALID_TASK_KIND", err.Error())
		return
	}
	page, _ := strconv.Atoi(c.Query("page"))
	pageSize, _ := strconv.Atoi(c.Query("pageSize"))
	items, total, counts, err := h.Store.ListAdminTasks(c.Request.Context(), c.Query("status"), c.Query("keyword"), page, pageSize, kind)
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, t := range items {
		provider := t.SupplierCode
		if provider == "" {
			provider = "-"
		}
		out = append(out, gin.H{
			"kind": taskKind(t.Kind),
			"id":   t.ID, "title": t.Title, "mode": t.Workflow, "modeId": t.WorkflowPublicID,
			"status": t.Status, "progress": t.Progress, "resolution": t.Resolution,
			"durationSec": t.DurationSec, "cost": t.Cost,
			"user": t.UserName, "userEmail": t.UserEmail,
			"provider": provider, "upstreamTaskId": t.UpstreamTaskID, "upstreamStatus": t.UpstreamStatus,
			"reviewRequired": t.ReviewRequired,
			"failReason":     t.FailReason,
			"time":           t.CreatedAt.Local().Format("01-02 15:04"),
			"updatedAt":      t.UpdatedAt,
		})
	}
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	response.OK(c, gin.H{"items": out, "total": total, "page": page, "pageSize": pageSize, "counts": counts})
}

func (h *AdminHandler) GetTask(c *gin.Context) {
	detail, err := h.Store.GetAdminTaskDetail(c.Request.Context(), c.Param("id"))
	if err != nil {
		if err == store.ErrNotFound {
			response.Fail(c, http.StatusNotFound, "NOT_FOUND", "任务不存在")
			return
		}
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	if detail["kind"] == "image" {
		url := fmt.Sprintf("/api/v1/admin/tasks/%s/image", c.Param("id"))
		if detail["status"] == "已完成" {
			var results []store.ImageResult
			raw, _ := json.Marshal(detail["results"])
			_ = json.Unmarshal(raw, &results)
			for i := range results {
				results[i].URL = url
				results[i].DownloadURL = url + "?download=true"
			}
			detail["results"] = results
			detail["thumbUrl"] = url
		} else {
			detail["results"] = []store.ImageResult{}
		}
		detail["resultUrl"], detail["resultOssUrl"] = "", ""
	}
	response.OK(c, detail)
}

func (h *AdminHandler) CancelTask(c *gin.Context) {
	task, refund, err := h.Store.AdminCancelTask(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"))
	if err != nil {
		switch {
		case errors.Is(err, store.ErrReconciliationForbidden):
			response.Fail(c, http.StatusForbidden, "FORBIDDEN", err.Error())
		case errors.Is(err, store.ErrNotFound):
			response.Fail(c, http.StatusNotFound, "NOT_FOUND", "任务不存在")
		case errors.Is(err, store.ErrAdminTaskCancellation):
			response.Fail(c, http.StatusConflict, "TASK_STATE_CHANGED", err.Error())
		default:
			_ = c.Error(err)
			response.Fail(c, http.StatusInternalServerError, "CANCEL_UNAVAILABLE", "取消结果暂未确认，请刷新任务核对后重试")
		}
		return
	}
	response.OK(c, gin.H{"task": gin.H{"id": task.ID, "status": task.Status}, "refund": refund})
}

func (h *AdminHandler) RetryTask(c *gin.Context) {
	task, err := h.Store.AdminRetryTask(c.Request.Context(), c.Param("id"))
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "task.retry_legacy", "task", task.ID, gin.H{})
	response.OK(c, gin.H{"task": gin.H{"id": task.ID, "status": task.Status}})
}
