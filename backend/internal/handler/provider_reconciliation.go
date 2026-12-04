package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/provider/autodl"
	"github.com/sbu2video/backend/internal/provider/imageapi"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

// ReconcileTask is administrator-only and never submits new provider work.
func (h *AdminHandler) ReconcileTask(c *gin.Context) {
	user := middleware.CurrentUser(c)
	if user == nil || user.Role != "admin" {
		response.Fail(c, http.StatusForbidden, "FORBIDDEN", "仅管理员可核对任务")
		return
	}
	var in store.TaskReconciliationInput
	if err := c.ShouldBindJSON(&in); err != nil {
		response.Fail(c, http.StatusBadRequest, "INVALID_RECONCILIATION", "核对参数无效")
		return
	}
	if err := in.Validate(); err != nil {
		response.Fail(c, http.StatusBadRequest, "INVALID_RECONCILIATION", err.Error())
		return
	}
	if in.Action == "retry_delivery" || in.Action == "refund_accepted" || in.Action == "refund" {
		detail, err := h.Store.GetAdminTaskDetail(c.Request.Context(), c.Param("id"))
		if err != nil {
			if errors.Is(err, store.ErrNotFound) {
				response.Fail(c, http.StatusNotFound, "NOT_FOUND", "任务不存在")
			} else {
				_ = c.Error(err)
				response.Fail(c, http.StatusInternalServerError, "INTERNAL", "任务状态读取失败，请刷新后重试")
			}
			return
		}
		actions, _ := detail["recoveryActions"].([]string)
		// Replays are resolved by the transaction even if a completed delivery
		// has already removed the local file.
		currentRecovery := detail["recoveryVersion"] == in.RecoveryVersion && slices.Contains(actions, in.Action)
		if in.Action == "retry_delivery" && currentRecovery {
			in.ImageDelivery, err = readImageDeliveryRecovery(h.Cfg.UploadDir, c.Param("id"))
			if err != nil {
				response.Fail(c, http.StatusConflict, "DELIVERY_FILE_UNAVAILABLE", "没有可恢复的完整图片文件，请核对供应商记录后处理退款")
				return
			}
		} else if detail["kind"] == "image" && ((in.Action == "refund_accepted" && currentRecovery) || (in.Action == "refund" && detail["upstreamStatus"] == "SUBMIT_UNKNOWN")) {
			// Refunds must also retain any file that reached disk before its
			// database record. Even an incomplete file needs eventual cleanup.
			path, findErr := findImageSpoolForCleanup(h.Cfg.UploadDir, c.Param("id"))
			if findErr != nil {
				_ = c.Error(findErr)
				response.Fail(c, http.StatusInternalServerError, "INTERNAL", "本地结果清理记录检查失败，请稍后重试")
				return
			}
			if path != "" {
				in.ImageDelivery = &store.ImageDeliveryRecovery{Path: path}
			}
		}
	}
	// Validate the existence of an accepted upstream task with the supplier
	// captured on this task. The operator must still confirm its ownership using
	// provider-side evidence; an existing random ID is not sufficient evidence.
	if in.Action == "resume" {
		detail, err := h.Store.GetAdminTaskDetail(c.Request.Context(), c.Param("id"))
		if err != nil {
			response.Fail(c, http.StatusNotFound, "NOT_FOUND", "任务不存在")
			return
		}
		// An already reconciled replay is handled by the store without making a
		if detail["kind"] == "image" {
			response.Fail(c, http.StatusBadRequest, "INVALID_RECONCILIATION", "同步图片接口不支持关联任务续查，请核对供应商记录")
			return
		}
		// An already reconciled replay is handled by the store without making a
		// supplier request, even if credentials/supply later become unavailable.
		if detail["upstreamStatus"] == "SUBMIT_UNKNOWN" {
			code, _ := detail["supplierCode"].(string)
			supplier, err := h.Store.GetSupplierByCode(c.Request.Context(), code)
			if err != nil {
				response.Fail(c, http.StatusConflict, "SUPPLIER_UNAVAILABLE", "无法读取锁定供应商，任务保持待核对")
				return
			}
			token, err := h.Store.ResolveSupplierToken(c.Request.Context(), h.Cfg.SecretKey, code, h.Cfg.AutoDLToken)
			if err != nil || token == "" {
				response.Fail(c, http.StatusConflict, "SUPPLIER_UNAVAILABLE", "锁定供应商凭据不可用，任务保持待核对")
				return
			}
			var snapshot struct {
				AdapterCode string `json:"adapterCode"`
			}
			raw, _ := json.Marshal(detail["executionSnapshot"])
			_ = json.Unmarshal(raw, &snapshot)
			if detail["executionType"] != "workflow" || snapshot.AdapterCode != "autodl_h3_v1" {
				response.Fail(c, http.StatusConflict, "ADAPTER_UNAVAILABLE", "当前执行适配器不支持核对，任务保持待核对")
				return
			}
			baseURL := supplier.BaseURL
			if baseURL == "" {
				baseURL = h.Cfg.AutoDLBaseURL
			}
			ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
			defer cancel()
			res, err := autodl.New(baseURL, token, supplier.AuthHeader).Query(ctx, in.UpstreamTaskID)
			if err != nil || res == nil || res.TaskID != in.UpstreamTaskID || !knownReconciliationStatus(res.Status) {
				response.Fail(c, http.StatusConflict, "UPSTREAM_UNVERIFIED", "上游任务无法核实，任务保持待核对，请核对任务 ID 和供应商记录")
				return
			}
		}
	}
	out, err := h.Store.ReconcileTaskSubmission(c.Request.Context(), user.ID, c.Param("id"), in)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrNotFound):
			response.Fail(c, http.StatusNotFound, "NOT_FOUND", "任务不存在")
		case errors.Is(err, store.ErrReconciliationInput):
			response.Fail(c, http.StatusBadRequest, "INVALID_RECONCILIATION", err.Error())
		case errors.Is(err, store.ErrReconciliationConflict):
			response.Fail(c, http.StatusConflict, "RECONCILIATION_CONFLICT", err.Error())
		case errors.Is(err, store.ErrReconciliationForbidden):
			response.Fail(c, http.StatusForbidden, "FORBIDDEN", err.Error())
		default:
			_ = c.Error(err)
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", "核对结果未保存，请刷新后重试")
		}
		return
	}
	response.OK(c, out)
}

func findImageSpoolForCleanup(root, taskID string) (string, error) {
	if root == "" {
		return "", nil
	}
	if taskID == "" || filepath.Base(taskID) != taskID || strings.ContainsAny(taskID, `/\`) {
		return "", store.ErrReconciliationInput
	}
	for _, extension := range []string{".png", ".jpg", ".gif"} {
		path := filepath.Join(root, "image-results", taskID+extension)
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return "", err
		}
		if info.Mode().IsRegular() {
			return path, nil
		}
	}
	return "", nil
}

// Only deterministic task-owned files are eligible. Paths and metadata cannot
// be supplied by the browser, and no provider request is made during recovery.
func readImageDeliveryRecovery(root, taskID string) (*store.ImageDeliveryRecovery, error) {
	if taskID == "" || filepath.Base(taskID) != taskID || strings.ContainsAny(taskID, `/\`) {
		return nil, store.ErrReconciliationInput
	}
	for _, extension := range []string{".png", ".jpg", ".gif"} {
		path := filepath.Join(root, "image-results", taskID+extension)
		info, err := os.Lstat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() < 1 || info.Size() > imageapi.MaxImageBytes {
			continue
		}
		file, err := os.Open(path)
		if err != nil {
			continue
		}
		data, readErr := io.ReadAll(io.LimitReader(file, imageapi.MaxImageBytes+1))
		file.Close()
		if readErr != nil || len(data) > imageapi.MaxImageBytes {
			continue
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(data))
		if err != nil || (format != "png" && format != "jpeg" && format != "gif") || cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > 64*1024*1024 {
			continue
		}
		// A header alone does not prove a partially written file is deliverable.
		if _, _, err = image.Decode(bytes.NewReader(data)); err != nil {
			continue
		}
		return &store.ImageDeliveryRecovery{Path: path, Result: store.ImageResult{
			ID: taskID + "_1", MimeType: "image/" + format, Width: cfg.Width, Height: cfg.Height, SizeBytes: int64(len(data)),
		}}, nil
	}
	return nil, store.ErrNotFound
}

func knownReconciliationStatus(status string) bool {
	switch strings.ToUpper(status) {
	case "QUEUED", "PENDING", "RUNNING", "PROCESSING", "SUCCESS", "COMPLETED", "DONE", "FAILED", "ERROR", "CANCELLED", "CANCELED":
		return true
	default:
		return false
	}
}
