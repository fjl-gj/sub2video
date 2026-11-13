package handler

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func imageError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, store.ErrTaskRemoved):
		response.Fail(c, 409, "TASK_REMOVED", store.ErrTaskRemoved.Error())
	case errors.Is(err, store.ErrNotFound):
		response.Fail(c, 404, "NOT_FOUND", "图片或项目不存在")
	case errors.Is(err, store.ErrImageConflict):
		response.Fail(c, 409, "PRICING_CHANGED", err.Error())
	case errors.Is(err, store.ErrImageRequestConflict):
		response.Fail(c, 409, "IDEMPOTENCY_CONFLICT", err.Error())
	case errors.Is(err, store.ErrCanvasConflict):
		response.Fail(c, 409, "CANVAS_CONFLICT", err.Error())
	case errors.Is(err, store.ErrImageUnavailable):
		response.Fail(c, 503, "IMAGE_UNAVAILABLE", err.Error())
	case errors.Is(err, store.ErrImageInsufficientBalance):
		response.Fail(c, 402, "INSUFFICIENT_BALANCE", err.Error())
	case errors.Is(err, store.ErrInvalidImageRequest):
		response.Fail(c, 400, "BAD_REQUEST", err.Error())
	default:
		response.Fail(c, 500, "IMAGE_REQUEST_UNCERTAIN", "图片请求状态尚未确认，请保留原请求并刷新核对")
	}
}
func (h *AdminHandler) GetImageSettings(c *gin.Context) {
	cfg, err := h.Store.GetImageSettings(c.Request.Context())
	if err != nil {
		imageError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, cfg)
}
func (h *AdminHandler) SaveImageSettings(c *gin.Context) {
	var in store.ImageSettings
	if err := c.ShouldBindJSON(&in); err != nil {
		response.Fail(c, 400, "BAD_REQUEST", "图片配置格式不正确")
		return
	}
	if err := store.ValidateImageSettings(&in); err != nil {
		response.Fail(c, 400, "BAD_REQUEST", err.Error())
		return
	}
	cfg, err := h.Store.SaveImageSettings(c.Request.Context(), h.Cfg.SecretKey, in)
	if err != nil {
		imageError(c, err)
		return
	}
	h.audit(c, "image-settings.update", "settings", "image", gin.H{"enabled": cfg.Enabled, "revision": cfg.Revision, "modelCount": len(cfg.Models)})
	response.OK(c, cfg)
}
func (h *ClientHandler) ImageCatalog(c *gin.Context) {
	cfg, err := h.Store.GetImageSettings(c.Request.Context())
	if err != nil {
		imageError(c, err)
		return
	}
	models := []store.ImageModel{}
	for _, m := range cfg.Models {
		if m.Enabled && len(m.Prices) > 0 {
			models = append(models, m)
		}
	}
	available := cfg.Enabled && cfg.APIKeyConfigured && cfg.BaseURL != "" && len(models) > 0 && h.Store.LoadObjectStore(c.Request.Context(), h.Cfg).Configured()
	reason := ""
	if !available {
		reason = "图片创作尚未开放，请联系管理员完成模型和售价配置"
	}
	response.OK(c, gin.H{"available": available, "reason": reason, "pricingRevision": strconv.FormatInt(cfg.Revision, 10), "models": models, "maxCount": 1, "maxReferences": 4})
}
func (h *ClientHandler) EstimateImage(c *gin.Context) {
	var in store.ImageParams
	if c.ShouldBindJSON(&in) != nil {
		response.Fail(c, 400, "BAD_REQUEST", "图片参数格式不正确")
		return
	}
	_, price, revision, err := h.Store.ResolveImagePrice(c.Request.Context(), middleware.CurrentUserID(c), &in)
	if err != nil {
		imageError(c, err)
		return
	}
	if !h.Store.LoadObjectStore(c.Request.Context(), h.Cfg).Configured() {
		imageError(c, store.ErrImageUnavailable)
		return
	}
	response.OK(c, gin.H{"available": true, "pricingRevision": revision, "billing": gin.H{"basis": "image", "pricePerImage": price, "estimatedTotal": price, "currency": "CNY"}, "selection": gin.H{"modelId": in.ModelID, "size": in.Size, "quality": in.Quality, "count": 1}})
}
func (h *ClientHandler) CreateImage(c *gin.Context) {
	var in store.ImageTaskInput
	if c.ShouldBindJSON(&in) != nil {
		response.Fail(c, 400, "BAD_REQUEST", "图片参数格式不正确")
		return
	}
	in.Preflight = func(ctx context.Context, st *store.Store) error {
		if !st.LoadObjectStore(ctx, h.Cfg).Configured() {
			return store.ErrImageUnavailable
		}
		return nil
	}
	created, err := h.Store.CreateImageTask(c.Request.Context(), middleware.CurrentUserID(c), in)
	if err != nil {
		imageError(c, err)
		return
	}
	response.OK(c, gin.H{"task": imageTaskDTO(created.Task, false), "orderId": created.OrderID, "balance": created.Balance, "alreadyDone": created.AlreadyDone})
}
func (h *ClientHandler) ListImages(c *gin.Context) {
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
	keyword := c.Query("keyword")
	if keyword == "" {
		keyword = c.Query("q")
	}
	items, total, counts, err := h.Store.ListImageTasks(c.Request.Context(), middleware.CurrentUserID(c), c.Query("status"), keyword, c.Query("clientRequestId"), page, size)
	if err != nil {
		imageError(c, err)
		return
	}
	list := []gin.H{}
	for i := range items {
		list = append(list, imageTaskDTO(&items[i], false))
	}
	response.OK(c, gin.H{"items": list, "total": total, "counts": counts, "page": page, "pageSize": size})
}
func (h *ClientHandler) GetImage(c *gin.Context) {
	if err := h.Store.TaskAvailable(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id")); err != nil {
		trashError(c, err)
		return
	}
	task, err := h.Store.GetImageTask(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"))
	if err != nil {
		imageError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, imageTaskDTO(task, false))
}
func imageTaskDTO(t *store.ImageTask, admin bool) gin.H {
	results := []store.ImageResult{}
	url := ""
	if t.Status == "已完成" && len(t.Results) > 0 {
		r := t.Results[0]
		url = fmt.Sprintf("/api/v1/client/images/tasks/%s/result", t.ID)
		if admin {
			url = fmt.Sprintf("/api/v1/admin/tasks/%s/image", t.ID)
		}
		r.URL = url
		r.DownloadURL = url + "?download=true"
		results = append(results, r)
	}
	failure := ""
	if t.ReviewRequired {
		failure = "提交结果正在核对，请勿重复提交；如需帮助请联系客服"
	} else {
		failure = clientSafeFailureReason(t.Status, t.FailureReason, t.RefundAmount > 0)
	}
	return gin.H{"id": t.ID, "kind": "image", "title": t.Title, "mode": "图片创作", "modeId": "image", "modelId": t.ImageParams.ModelID, "status": t.Status, "progress": t.Progress, "prompt": t.Prompt, "sourceMeta": t.ImageParams.SourceMeta, "imageParams": t.ImageParams, "results": results, "projectId": t.ProjectID, "canvasContext": t.CanvasContext, "cost": t.Cost, "refundAmount": t.RefundAmount, "thumbUrl": url, "downloadUrl": func() string {
		if url != "" {
			return url + "?download=true"
		}
		return ""
	}(), "deliveryStatus": t.DeliveryStatus, "duration": "1 张", "durationSeconds": 0, "resolution": t.ImageParams.Size, "canCancel": t.CanCancel, "reviewRequired": t.ReviewRequired, "failureReason": failure, "savedToProject": t.SavedToProject, "clientRequestId": t.ClientRequestID, "time": t.UpdatedAt.Local().Format("01-02 15:04"), "createdAt": t.CreatedAt, "updatedAt": t.UpdatedAt}
}
func (h *ClientHandler) GetImageResult(c *gin.Context) {
	if err := h.Store.TaskAvailable(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id")); err != nil {
		trashError(c, err)
		return
	}
	h.imageResult(c, middleware.CurrentUserID(c))
}
func (h *AdminHandler) GetImageResult(c *gin.Context) {
	var userID int64
	if err := h.Store.Pool.QueryRow(c.Request.Context(), `SELECT user_id FROM generation_tasks WHERE public_id=$1 AND task_kind='image'`, c.Param("id")).Scan(&userID); err != nil {
		response.Fail(c, 404, "NOT_FOUND", "图片不存在")
		return
	}
	client := &ClientHandler{Store: h.Store, Cfg: h.Cfg}
	client.imageResult(c, userID)
}
func (h *ClientHandler) imageResult(c *gin.Context, userID int64) {
	task, err := h.Store.GetImageTask(c.Request.Context(), userID, c.Param("id"))
	if err != nil || task.Status != "已完成" || len(task.Results) != 1 {
		response.Fail(c, 404, "NOT_FOUND", "图片尚未完成交付")
		return
	}
	objects := h.Store.LoadObjectStore(c.Request.Context(), h.Cfg)
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
	defer cancel()
	stored := task.Results[0]
	var fresh string
	if c.Query("download") == "true" {
		fresh, err = objects.RefreshDownloadURL(ctx, stored.URL, task.Title+imageExtension(stored.MimeType), time.Hour)
	} else {
		fresh, err = objects.RefreshGetURL(ctx, stored.URL, time.Hour)
	}
	if err != nil || fresh == "" {
		response.Fail(c, 503, "DELIVERY_UNAVAILABLE", "图片访问地址暂不可用，请稍后重试")
		return
	}
	c.Header("Cache-Control", "private, no-store")
	c.Redirect(http.StatusFound, fresh)
}
func imageExtension(mime string) string {
	switch mime {
	case "image/jpeg":
		return ".jpg"
	case "image/gif":
		return ".gif"
	default:
		return ".png"
	}
}
func (h *ClientHandler) GetCanvas(c *gin.Context) {
	doc, err := h.Store.GetCanvas(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"))
	if err != nil {
		imageError(c, err)
		return
	}
	response.OK(c, doc)
}
func (h *ClientHandler) SaveCanvas(c *gin.Context) {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 1<<20)
	// Reject undeclared fields so temporary signed URLs or base64 cannot silently
	// become part of a durable project document.
	var in struct {
		store.CanvasDocument
		ExpectedRevision int64 `json:"expectedRevision"`
	}
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&in); err != nil {
		response.Fail(c, 400, "BAD_REQUEST", "画布格式不正确，仅支持素材或任务引用")
		return
	}
	if strings.TrimSpace(in.ProjectID) != "" && in.ProjectID != c.Param("id") {
		response.Fail(c, 400, "BAD_REQUEST", "画布项目不一致")
		return
	}
	doc, err := h.Store.SaveCanvas(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), in.ExpectedRevision, in.CanvasDocument)
	if err != nil {
		imageError(c, err)
		return
	}
	response.OK(c, doc)
}
