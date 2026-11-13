package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func trashError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		response.Fail(c, 404, "NOT_FOUND", "内容不存在")
	case errors.Is(err, store.ErrTrashConflict):
		response.Fail(c, 409, "TRASH_CONFLICT", err.Error())
	case errors.Is(err, store.ErrTrashRetention):
		response.Fail(c, 400, "BAD_REQUEST", err.Error())
	default:
		response.Fail(c, 500, "INTERNAL", "回收站操作失败，请重试")
	}
}

func (h *ClientHandler) ListTrash(c *gin.Context) {
	page, _ := strconv.Atoi(c.Query("page"))
	size, _ := strconv.Atoi(c.Query("pageSize"))
	if page < 1 {
		page = 1
	}
	if size < 1 {
		size = 20
	}
	if size > 100 {
		size = 100
	}
	kind := c.Query("kind")
	if kind != "" && kind != "all" && kind != "project" && kind != "task" {
		response.Fail(c, 400, "BAD_REQUEST", "回收站类型不正确")
		return
	}
	items, total, err := h.Store.ListTrash(c.Request.Context(), middleware.CurrentUserID(c), kind, page, size)
	if err != nil {
		trashError(c, err)
		return
	}
	response.OK(c, gin.H{"items": items, "total": total, "page": page, "pageSize": size})
}
func (h *ClientHandler) TrashSettings(c *gin.Context) {
	days, err := h.Store.TrashRetention(c.Request.Context(), middleware.CurrentUserID(c))
	if err != nil {
		trashError(c, err)
		return
	}
	response.OK(c, gin.H{"retentionDays": days, "minRetentionDays": 1, "maxRetentionDays": 365})
}
func (h *ClientHandler) UpdateTrashSettings(c *gin.Context) {
	var in struct {
		RetentionDays int `json:"retentionDays"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&in); err != nil {
		response.Fail(c, 400, "BAD_REQUEST", "保留时间需为 1 至 365 天")
		return
	}
	if err := h.Store.SetTrashRetention(c.Request.Context(), middleware.CurrentUserID(c), in.RetentionDays); err != nil {
		trashError(c, err)
		return
	}
	h.TrashSettings(c)
}
func (h *ClientHandler) TrashTask(c *gin.Context) {
	if err := h.Store.TrashTask(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id")); err != nil {
		trashError(c, err)
		return
	}
	response.OK(c, gin.H{"ok": true})
}
func (h *ClientHandler) RestoreTask(c *gin.Context) {
	if err := h.Store.RestoreTask(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id")); err != nil {
		trashError(c, err)
		return
	}
	response.OK(c, gin.H{"ok": true})
}
func (h *ClientHandler) PurgeTask(c *gin.Context) {
	if c.Query("permanent") != "true" {
		response.Fail(c, 400, "BAD_REQUEST", "请从回收站确认永久删除")
		return
	}
	if err := h.Store.PurgeTask(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id")); err != nil {
		trashError(c, err)
		return
	}
	response.OK(c, gin.H{"ok": true})
}
