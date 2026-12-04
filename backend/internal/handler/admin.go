package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/mail"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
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

func (h *AdminHandler) ListSuppliers(c *gin.Context) {
	page, pageSize, paged := adminPageQuery(c)
	if paged {
		items, total, err := h.Store.ListAdminSuppliersPage(c.Request.Context(), page, pageSize, strings.TrimSpace(c.Query("keyword")))
		if err != nil {
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
			return
		}
		out := make([]gin.H, 0, len(items))
		for _, sp := range items {
			status := "未配置"
			if sp.TokenConfigured {
				status = "已配置"
			}
			if !sp.Enabled {
				status = "未启用"
			} else if sp.TokenConfigured {
				status = "就绪"
			}
			out = append(out, gin.H{"id": sp.ID, "code": sp.Code, "name": sp.Name, "baseUrl": sp.BaseURL,
				"enabled": sp.Enabled, "hasToken": sp.TokenConfigured, "status": status, "updatedAt": sp.UpdatedAt})
		}
		response.OK(c, gin.H{"items": out, "total": total, "page": page, "pageSize": pageSize})
		return
	}
	items, err := h.Store.ListSuppliers(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, sp := range items {
		status := "未配置"
		if sp.TokenConfigured {
			status = "已配置"
		}
		if !sp.Enabled {
			status = "未启用"
		} else if sp.TokenConfigured {
			status = "就绪"
		}
		out = append(out, gin.H{
			"id": sp.ID, "code": sp.Code, "name": sp.Name, "baseUrl": sp.BaseURL,
			"enabled": sp.Enabled, "hasToken": sp.TokenConfigured, "status": status,
			"updatedAt": sp.UpdatedAt,
		})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) CreateSupplier(c *gin.Context) {
	var req struct {
		Code    string `json:"code" binding:"required"`
		Name    string `json:"name" binding:"required"`
		BaseURL string `json:"baseUrl"`
		Token   string `json:"token"`
		Enabled *bool  `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	sp, err := h.Store.CreateSupplier(c.Request.Context(), req.Code, req.Name, req.BaseURL, req.Token, h.Cfg.SecretKey, enabled)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "supplier.create", "supplier", sp.ID, gin.H{"code": sp.Code, "credentialsConfigured": req.Token != ""})
	response.Created(c, gin.H{
		"id": sp.ID, "code": sp.Code, "name": sp.Name, "baseUrl": sp.BaseURL,
		"enabled": sp.Enabled, "hasToken": sp.TokenConfigured,
	})
}

func (h *AdminHandler) UpdateSupplier(c *gin.Context) {
	id := c.Param("id")
	var req struct {
		Name    *string `json:"name"`
		BaseURL *string `json:"baseUrl"`
		Enabled *bool   `json:"enabled"`
		Token   string  `json:"token"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	sp, err := h.Store.UpdateSupplier(c.Request.Context(), id, req.Name, req.BaseURL, req.Enabled, req.Token, h.Cfg.SecretKey)
	if err != nil {
		if err == store.ErrNotFound {
			response.Fail(c, http.StatusNotFound, "NOT_FOUND", "supplier not found")
			return
		}
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "supplier.update", "supplier", sp.ID, gin.H{"credentialsUpdated": req.Token != "", "enabled": sp.Enabled})
	response.OK(c, gin.H{
		"id": sp.ID, "code": sp.Code, "name": sp.Name, "baseUrl": sp.BaseURL,
		"enabled": sp.Enabled, "hasToken": sp.TokenConfigured,
	})
}

func (h *AdminHandler) ListRoutes(c *gin.Context) {
	items, err := h.Store.ListRoutes(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, r := range items {
		out = append(out, gin.H{
			"id": r.ID, "supplierId": r.SupplierID, "supplierCode": r.SupplierCode, "supplierName": r.SupplierName,
			"modelId": r.ModelID, "modelCode": r.ModelCode, "clientWorkflowId": r.ClientWorkflowID,
			"workflowId": r.WorkflowID, "name": r.Name, "enabled": r.Enabled,
			"costPerSecPeak": r.CostPerSecPeak, "costPerSecOffpeak": r.CostPerSecOffpeak,
			"conditions": r.Conditions, "priority": r.Priority,
		})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) CreateRoute(c *gin.Context) {
	var req struct {
		SupplierID        string                 `json:"supplierId" binding:"required"`
		ModelID           string                 `json:"modelId" binding:"required"`
		WorkflowID        string                 `json:"workflowId" binding:"required"`
		ClientWorkflowID  string                 `json:"clientWorkflowId"`
		Name              string                 `json:"name"`
		Enabled           *bool                  `json:"enabled"`
		CostPerSecPeak    float64                `json:"costPerSecPeak"`
		CostPerSecOffpeak float64                `json:"costPerSecOffpeak"`
		Conditions        *store.RouteConditions `json:"conditions"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	cond := store.RouteConditions{}
	if req.Conditions != nil {
		cond = *req.Conditions
	}
	r, err := h.Store.CreateRoute(c.Request.Context(), req.SupplierID, req.ModelID, req.WorkflowID, req.Name,
		req.CostPerSecPeak, req.CostPerSecOffpeak, enabled, cond, req.ClientWorkflowID)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	response.Created(c, gin.H{
		"id": r.ID, "workflowId": r.WorkflowID, "name": r.Name, "enabled": r.Enabled,
		"clientWorkflowId": r.ClientWorkflowID,
		"costPerSecPeak":   r.CostPerSecPeak, "costPerSecOffpeak": r.CostPerSecOffpeak,
	})
}

func (h *AdminHandler) CreateModel(c *gin.Context) {
	var req struct {
		CarrierID   string `json:"carrierId" binding:"required"`
		Code        string `json:"code" binding:"required"`
		Name        string `json:"name" binding:"required"`
		Description string `json:"description"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	m, err := h.Store.CreateModel(c.Request.Context(), req.CarrierID, req.Code, req.Name, req.Description, "")
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "model.create", "model", m.ID, gin.H{"carrierId": req.CarrierID, "code": m.Code})
	response.Created(c, gin.H{
		"id": m.ID, "code": m.Code, "name": m.Name, "carrierCode": m.CarrierCode,
		"enabled": m.Enabled,
	})
}

func (h *AdminHandler) UpdateRoute(c *gin.Context) {
	id := c.Param("id")
	var req struct {
		Enabled           *bool                  `json:"enabled"`
		CostPerSecPeak    *float64               `json:"costPerSecPeak"`
		CostPerSecOffpeak *float64               `json:"costPerSecOffpeak"`
		WorkflowID        *string                `json:"workflowId"`
		Name              *string                `json:"name"`
		Conditions        *store.RouteConditions `json:"conditions"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	r, err := h.Store.UpdateRoute(c.Request.Context(), id, req.Enabled, req.CostPerSecPeak, req.CostPerSecOffpeak, req.Conditions, req.WorkflowID, req.Name)
	if err != nil {
		if err == store.ErrNotFound {
			response.Fail(c, http.StatusNotFound, "NOT_FOUND", "route not found")
			return
		}
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	response.OK(c, gin.H{
		"id": r.ID, "workflowId": r.WorkflowID, "name": r.Name, "enabled": r.Enabled,
		"costPerSecPeak": r.CostPerSecPeak, "costPerSecOffpeak": r.CostPerSecOffpeak, "conditions": r.Conditions,
	})
}

func (h *AdminHandler) ListCarriers(c *gin.Context) {
	page, pageSize, paged := adminPageQuery(c)
	if paged {
		carriers, models, total, err := h.Store.ListAdminCarriersWithModelsPage(c.Request.Context(), page, pageSize, strings.TrimSpace(c.Query("keyword")))
		if err != nil {
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
			return
		}
		cOut := make([]gin.H, 0, len(carriers))
		for _, car := range carriers {
			cOut = append(cOut, gin.H{"id": car.ID, "code": car.Code, "name": car.Name, "description": car.Description, "enabled": car.Enabled})
		}
		mOut := make([]gin.H, 0, len(models))
		for _, model := range models {
			mOut = append(mOut, gin.H{"id": model.ID, "carrierId": model.CarrierID, "carrierCode": model.CarrierCode, "code": model.Code,
				"name": model.Name, "description": model.Description, "enabled": model.Enabled})
		}
		response.OK(c, gin.H{"carriers": cOut, "models": mOut, "total": total, "page": page, "pageSize": pageSize,
			"cosConfigured":   h.Store.LoadObjectStore(c.Request.Context(), h.Cfg).Configured(),
			"storageProvider": h.Store.StorageProvider(c.Request.Context()), "autodlEnvToken": h.Cfg.AutoDLToken != ""})
		return
	}
	carriers, models, err := h.Store.ListCarriersWithModels(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	cOut := make([]gin.H, 0, len(carriers))
	for _, car := range carriers {
		cOut = append(cOut, gin.H{
			"id": car.ID, "code": car.Code, "name": car.Name, "description": car.Description, "enabled": car.Enabled,
		})
	}
	mOut := make([]gin.H, 0, len(models))
	for _, m := range models {
		mOut = append(mOut, gin.H{
			"id": m.ID, "carrierId": m.CarrierID, "carrierCode": m.CarrierCode, "code": m.Code,
			"name": m.Name, "description": m.Description, "enabled": m.Enabled,
		})
	}
	response.OK(c, gin.H{
		"carriers": cOut, "models": mOut,
		"cosConfigured":   h.Store.LoadObjectStore(c.Request.Context(), h.Cfg).Configured(),
		"storageProvider": h.Store.StorageProvider(c.Request.Context()),
		"autodlEnvToken":  h.Cfg.AutoDLToken != "",
	})
}

func (h *AdminHandler) GetSettings(c *gin.Context) {
	keys := []string{
		"smtp_host", "smtp_port", "smtp_username", "smtp_from", "smtp_from_name", "smtp_use_tls",
		"email_verify_enabled", "password_reset_enabled", "registration_enabled", "frontend_url",
		"input_retention_days", "result_retention_days", "notify_task", "audit_enabled",
		"cos_secret_id", "cos_bucket", "cos_region", "cos_use_intranet",
		"storage_provider", "minio_endpoint", "minio_access_key", "minio_bucket", "minio_use_ssl", "minio_public_base",
		"initial_balance", "storage_quota_gb",
	}
	m, err := h.Store.GetSettings(c.Request.Context(), keys)
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	pwd, _ := h.Store.GetSetting(c.Request.Context(), "smtp_password")
	cosKey, _ := h.Store.GetSetting(c.Request.Context(), "cos_secret_key")
	minioKey, _ := h.Store.GetSetting(c.Request.Context(), "minio_secret_key")
	provider := m["storage_provider"]
	if provider == "" {
		provider = "minio"
	}
	response.OK(c, gin.H{
		"smtpHost": m["smtp_host"], "smtpPort": m["smtp_port"], "smtpUsername": m["smtp_username"],
		"smtpFrom": m["smtp_from"], "smtpFromName": m["smtp_from_name"],
		"smtpUseTls":             m["smtp_use_tls"] != "false",
		"smtpPasswordConfigured": pwd != "",
		"emailVerifyEnabled":     m["email_verify_enabled"] == "true",
		"passwordResetEnabled":   m["password_reset_enabled"] == "true",
		"registrationEnabled":    m["registration_enabled"] != "false",
		"frontendUrl":            m["frontend_url"],
		"inputRetentionDays":     m["input_retention_days"],
		"resultRetentionDays":    m["result_retention_days"],
		"notifyTask":             m["notify_task"] != "false",
		"auditEnabled":           m["audit_enabled"] != "false",
		"storageProvider":        provider,
		"cosSecretId":            "", "cosSecretIdConfigured": m["cos_secret_id"] != "", "cosBucket": m["cos_bucket"], "cosRegion": m["cos_region"],
		"cosUseIntranet":         m["cos_use_intranet"] == "true",
		"cosSecretKeyConfigured": cosKey != "",
		"minioEndpoint":          m["minio_endpoint"],
		"minioAccessKey":         "", "minioAccessKeyConfigured": m["minio_access_key"] != "",
		"minioBucket":              m["minio_bucket"],
		"minioUseSsl":              m["minio_use_ssl"] == "true",
		"minioPublicBase":          m["minio_public_base"],
		"minioSecretKeyConfigured": minioKey != "",
		"initialBalance":           m["initial_balance"],
		"storageQuotaGb":           m["storage_quota_gb"],
	})
}

func (h *AdminHandler) UpdateSettings(c *gin.Context) {
	var req map[string]any
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	kv := map[string]string{}
	mapStr := func(jsonKey, dbKey string) {
		if v, ok := req[jsonKey]; ok {
			switch t := v.(type) {
			case string:
				kv[dbKey] = t
			case bool:
				if t {
					kv[dbKey] = "true"
				} else {
					kv[dbKey] = "false"
				}
			case float64:
				kv[dbKey] = strconv.FormatInt(int64(t), 10)
			}
		}
	}
	mapStr("smtpHost", "smtp_host")
	mapStr("smtpPort", "smtp_port")
	mapStr("smtpUsername", "smtp_username")
	mapStr("smtpFrom", "smtp_from")
	mapStr("smtpFromName", "smtp_from_name")
	mapStr("smtpUseTls", "smtp_use_tls")
	mapStr("emailVerifyEnabled", "email_verify_enabled")
	mapStr("passwordResetEnabled", "password_reset_enabled")
	mapStr("registrationEnabled", "registration_enabled")
	mapStr("frontendUrl", "frontend_url")
	mapStr("inputRetentionDays", "input_retention_days")
	mapStr("resultRetentionDays", "result_retention_days")
	mapStr("notifyTask", "notify_task")
	mapStr("auditEnabled", "audit_enabled")
	if value, ok := req["cosSecretId"].(string); ok && strings.TrimSpace(value) != "" {
		kv["cos_secret_id"] = strings.TrimSpace(value)
	}
	mapStr("cosBucket", "cos_bucket")
	mapStr("cosRegion", "cos_region")
	mapStr("cosUseIntranet", "cos_use_intranet")
	mapStr("storageProvider", "storage_provider")
	mapStr("minioEndpoint", "minio_endpoint")
	if value, ok := req["minioAccessKey"].(string); ok && strings.TrimSpace(value) != "" {
		kv["minio_access_key"] = strings.TrimSpace(value)
	}
	mapStr("minioBucket", "minio_bucket")
	mapStr("minioUseSsl", "minio_use_ssl")
	mapStr("minioPublicBase", "minio_public_base")
	mapStr("initialBalance", "initial_balance")
	mapStr("storageQuotaGb", "storage_quota_gb")
	if v, ok := req["smtpPassword"].(string); ok && strings.TrimSpace(v) != "" {
		kv["smtp_password"] = strings.TrimSpace(v)
	}
	if err := h.Store.SetSettings(c.Request.Context(), kv); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "settings.update", "settings", "platform", gin.H{
		"changedCount": len(kv), "smtpPasswordUpdated": strings.TrimSpace(stringValue(req["smtpPassword"])) != "",
		"cosSecretUpdated":   strings.TrimSpace(stringValue(req["cosSecretKey"])) != "",
		"minioSecretUpdated": strings.TrimSpace(stringValue(req["minioSecretKey"])) != "",
	})
	if v, ok := req["cosSecretKey"].(string); ok && strings.TrimSpace(v) != "" {
		if err := h.Store.SaveCOSSecretKey(c.Request.Context(), h.Cfg.SecretKey, strings.TrimSpace(v)); err != nil {
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
	}
	if v, ok := req["minioSecretKey"].(string); ok && strings.TrimSpace(v) != "" {
		if err := h.Store.SaveMinIOSecretKey(c.Request.Context(), h.Cfg.SecretKey, strings.TrimSpace(v)); err != nil {
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
	}
	// best-effort ensure bucket when minio is active
	if st := h.Store.LoadObjectStore(c.Request.Context(), h.Cfg); st.Configured() {
		_ = st.EnsureBucket(c.Request.Context())
	}
	h.GetSettings(c)
}

func (h *AdminHandler) TestSMTP(c *gin.Context) {
	if h.Mail == nil {
		response.Fail(c, http.StatusServiceUnavailable, "EMAIL_NOT_CONFIGURED", "mail service unavailable")
		return
	}
	if err := h.Mail.TestConnection(c.Request.Context()); err != nil {
		response.Fail(c, http.StatusBadRequest, "SMTP_TEST_FAILED", err.Error())
		return
	}
	response.OK(c, gin.H{"status": "ok"})
}

func (h *AdminHandler) ListWorkflows(c *gin.Context) {
	items, err := h.Store.ListPlatformWorkflows(c.Request.Context(), false)
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, w := range items {
		statusCN := "草稿"
		switch w.Status {
		case "published":
			statusCN = "已上架"
		case "disabled":
			statusCN = "未开放"
		}
		priceLabel := "待定"
		if rule, err := h.Store.FindActivePrice(c.Request.Context(), w.Code, "768P"); err == nil {
			priceLabel = fmt.Sprintf("%.2f 元/秒", rule.PricePerSec)
		}
		carrier := w.CarrierName
		if carrier == "" {
			carrier = w.ModelCode
		}
		out = append(out, gin.H{
			"id": w.ID, "code": w.Code, "name": w.Name, "description": w.Description,
			"status": statusCN, "statusRaw": w.Status, "badge": w.Badge,
			"modelId": w.ModelID, "modelCode": w.ModelCode, "carrier": carrier, "price": priceLabel,
			"updatedAt": w.UpdatedAt,
		})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) CreateWorkflow(c *gin.Context) {
	var req struct {
		Code        string `json:"code" binding:"required"`
		Name        string `json:"name" binding:"required"`
		Description string `json:"description"`
		ModelID     string `json:"modelId" binding:"required"`
		Status      string `json:"status"`
		Badge       string `json:"badge"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	w, err := h.Store.CreatePlatformWorkflow(c.Request.Context(), req.Code, req.Name, req.Description, req.ModelID, req.Status, req.Badge)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	response.Created(c, gin.H{"id": w.ID, "code": w.Code, "name": w.Name, "status": w.Status, "modelCode": w.ModelCode})
}

func (h *AdminHandler) UpdateWorkflow(c *gin.Context) {
	id := c.Param("id")
	var req struct {
		Status      *string `json:"status"`
		Name        *string `json:"name"`
		Description *string `json:"description"`
		ModelID     *string `json:"modelId"`
		Badge       *string `json:"badge"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	// backward-compatible: status-only toggle
	if req.Name == nil && req.Description == nil && req.ModelID == nil && req.Badge == nil && req.Status != nil {
		status := *req.Status
		switch status {
		case "已上架", "published":
			status = "published"
		case "草稿", "draft":
			status = "draft"
		case "未开放", "disabled":
			status = "disabled"
		default:
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "invalid status")
			return
		}
		w, err := h.Store.UpdatePlatformWorkflowStatus(c.Request.Context(), id, status)
		if err != nil {
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
			return
		}
		response.OK(c, gin.H{"id": w.ID, "code": w.Code, "status": w.Status})
		return
	}
	w, err := h.Store.UpdatePlatformWorkflow(c.Request.Context(), id, req.Name, req.Description, req.ModelID, req.Status, req.Badge)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	response.OK(c, gin.H{
		"id": w.ID, "code": w.Code, "name": w.Name, "description": w.Description,
		"status": w.Status, "modelCode": w.ModelCode, "badge": w.Badge,
	})
}

func (h *AdminHandler) ListPricing(c *gin.Context) {
	items, err := h.Store.ListPricingRules(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	routes, _ := h.Store.ListRoutes(c.Request.Context())
	routeCost := map[string]float64{} // modelCode -> min peak cost among enabled
	for _, rt := range routes {
		if !rt.Enabled {
			continue
		}
		if cur, ok := routeCost[rt.ModelCode]; !ok || rt.CostPerSecPeak < cur {
			routeCost[rt.ModelCode] = rt.CostPerSecPeak
		}
	}
	// map workflow -> model via workflows list
	wfs, _ := h.Store.ListPlatformWorkflows(c.Request.Context(), false)
	wfModel := map[string]string{}
	for _, w := range wfs {
		wfModel[w.Code] = w.ModelCode
	}
	out := make([]gin.H, 0, len(items))
	for _, r := range items {
		statusCN := "草稿"
		if r.Status == "active" {
			statusCN = "生效中"
		}
		cost := r.CostHintPerSec
		if mc := wfModel[r.WorkflowCode]; mc != "" {
			if v, ok := routeCost[mc]; ok {
				cost = v
			}
		}
		out = append(out, gin.H{
			"id": r.ID, "name": r.Name, "workflowId": r.WorkflowID, "workflowCode": r.WorkflowCode,
			"resolution": r.Resolution, "cost": fmt.Sprintf("%.2f", cost),
			"price": fmt.Sprintf("%.2f", r.PricePerSec), "pricePerSec": r.PricePerSec,
			"duration": "按秒", "status": statusCN, "version": r.Version,
		})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) UpdatePricing(c *gin.Context) {
	id := c.Param("id")
	var req struct {
		PricePerSec *float64 `json:"pricePerSec"`
		Price       *string  `json:"price"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	var price float64
	if req.PricePerSec != nil {
		price = *req.PricePerSec
	} else if req.Price != nil {
		p, err := strconv.ParseFloat(*req.Price, 64)
		if err != nil {
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "invalid price")
			return
		}
		price = p
	} else {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "price required")
		return
	}
	r, err := h.Store.UpdatePricingRulePrice(c.Request.Context(), id, price)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	response.OK(c, gin.H{"id": r.ID, "pricePerSec": r.PricePerSec, "version": r.Version})
}

func (h *AdminHandler) ListCreationModes(c *gin.Context) {
	items, err := h.Store.ListAdminCreationModes(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, item := range items {
		out = append(out, gin.H{"id": item.ID, "code": item.Code, "name": item.Name, "description": item.Description,
			"status": item.Status, "sortOrder": item.SortOrder})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) UpdateCreationMode(c *gin.Context) {
	var req struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Status      *string `json:"status"`
		SortOrder   *int    `json:"sortOrder"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.UpdateCreationMode(c.Request.Context(), c.Param("id"), req.Name, req.Description, req.Status, req.SortOrder)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "creation_mode.update", "creation_mode", item.ID, gin.H{"status": item.Status, "sortOrder": item.SortOrder})
	response.OK(c, gin.H{"id": item.ID, "name": item.Name, "description": item.Description, "status": item.Status, "sortOrder": item.SortOrder})
}

func (h *AdminHandler) ListModelConfigurations(c *gin.Context) {
	items, err := h.Store.ListModelConfigurations(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, item := range items {
		out = append(out, gin.H{
			"modelId": item.ModelID, "modelCode": item.ModelCode, "modelName": item.ModelName,
			"carrierId": item.CarrierID, "carrierName": item.CarrierName,
			"workflowId": item.WorkflowID, "workflowName": item.WorkflowName,
			"enabled": item.Enabled, "recommendationRank": item.RecommendationRank,
			"displayBadge": item.DisplayBadge, "defaultDuration": item.DefaultDuration,
			"defaultResolution":    item.DefaultResolution,
			"preferredExecutionId": item.PreferredExecutionID, "revision": item.Revision,
		})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) UpsertModelConfiguration(c *gin.Context) {
	var req struct {
		ModelID              string          `json:"modelId" binding:"required"`
		WorkflowID           string          `json:"workflowId" binding:"required"`
		Enabled              *bool           `json:"enabled"`
		RecommendationRank   *int            `json:"recommendationRank"`
		DisplayBadge         *string         `json:"displayBadge"`
		DefaultDuration      *int            `json:"defaultDuration"`
		DefaultResolution    *string         `json:"defaultResolution"`
		PreferredExecutionID json.RawMessage `json:"preferredExecutionId"`
		ExpectedRevision     *int64          `json:"expectedRevision"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	current := store.ModelConfiguration{Enabled: true, RecommendationRank: 1, DefaultDuration: 5, DefaultResolution: "768P"}
	items, err := h.Store.ListModelConfigurations(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", "工作流设置暂时无法读取")
		return
	}
	for _, item := range items {
		if item.ModelID == req.ModelID && item.WorkflowID == req.WorkflowID {
			current = item
			break
		}
	}
	if req.Enabled != nil {
		current.Enabled = *req.Enabled
	}
	if req.RecommendationRank != nil {
		current.RecommendationRank = *req.RecommendationRank
	}
	if req.DisplayBadge != nil {
		current.DisplayBadge = *req.DisplayBadge
	}
	if req.DefaultDuration != nil {
		current.DefaultDuration = *req.DefaultDuration
	}
	if req.DefaultResolution != nil {
		current.DefaultResolution = *req.DefaultResolution
	}
	var selection []store.ModelRoutingSelection
	if req.PreferredExecutionID != nil {
		var preferred *string
		if err := json.Unmarshal(req.PreferredExecutionID, &preferred); err != nil || preferred != nil && strings.TrimSpace(*preferred) == "" || req.ExpectedRevision == nil || *req.ExpectedRevision < 0 {
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "请选择有效工作流并重新读取当前配置版本")
			return
		}
		selection = append(selection, store.ModelRoutingSelection{PreferredExecutionID: preferred, ExpectedRevision: *req.ExpectedRevision, SupplierTokenFallback: h.Cfg.AutoDLToken})
	}
	if err := h.Store.UpsertModeModelPolicy(c.Request.Context(), req.WorkflowID, req.ModelID, current.Enabled, current.RecommendationRank, current.DisplayBadge, current.DefaultDuration, current.DefaultResolution, selection...); err != nil {
		if errors.Is(err, store.ErrModelRoutingConflict) {
			response.Fail(c, http.StatusConflict, "MODEL_CONFIGURATION_CONFLICT", err.Error())
			return
		}
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	audit := gin.H{"workflowId": req.WorkflowID, "enabled": current.Enabled, "recommendationRank": current.RecommendationRank}
	if len(selection) > 0 {
		audit["preferredExecutionId"] = selection[0].PreferredExecutionID
		audit["expectedRevision"] = selection[0].ExpectedRevision
		audit["revision"] = selection[0].ExpectedRevision + 1
		audit["routingMode"] = "auto"
		if selection[0].PreferredExecutionID != nil {
			audit["routingMode"] = "fixed"
		}
	}
	h.audit(c, "model_configuration.upsert", "model", req.ModelID, audit)
	response.OK(c, gin.H{"ok": true})
}

func offeringDTO(item store.SupplierOffering) gin.H {
	return gin.H{"id": item.ID, "supplierId": item.SupplierID, "supplierName": item.SupplierName, "modelId": item.ModelID,
		"executionId": item.ExecutionID,
		"modelName":   item.ModelName, "carrierName": item.CarrierName, "modeId": item.ModeID, "modeName": item.ModeName,
		"name": item.Name, "executionType": item.ExecutionType, "apiModelCode": item.APIModelCode, "apiVersion": item.APIVersion,
		"workflowCode": item.WorkflowCode, "upstreamWorkflowId": item.UpstreamWorkflowID, "adapterCode": item.AdapterCode, "enabled": item.Enabled,
		"healthStatus": item.HealthStatus, "quotaStatus": item.QuotaStatus, "priority": item.Priority, "minDurationSec": item.MinDurationSec, "maxDurationSec": item.MaxDurationSec,
		"resolutions": item.Resolutions, "aspectRatios": item.AspectRatios, "minImages": item.MinImages, "maxImages": item.MaxImages,
		"supportsGeneratedAudio": item.SupportsGeneratedAudio}
}

func (h *AdminHandler) ListOfferings(c *gin.Context) {
	page, pageSize, paged := adminPageQuery(c)
	if paged {
		items, total, err := h.Store.ListAdminOfferingsPage(c.Request.Context(), page, pageSize,
			strings.TrimSpace(c.Query("executionType")), strings.TrimSpace(c.Query("carrierId")),
			strings.TrimSpace(c.Query("modelId")), strings.TrimSpace(c.Query("supplierId")))
		if err != nil {
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
			return
		}
		out := make([]gin.H, 0, len(items))
		for _, item := range items {
			out = append(out, offeringDTO(item))
		}
		response.OK(c, gin.H{"items": out, "total": total, "page": page, "pageSize": pageSize})
		return
	}
	items, err := h.Store.ListSupplierOfferings(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, item := range items {
		out = append(out, offeringDTO(item))
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) CreateOffering(c *gin.Context) {
	var req store.SupplierOffering
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.CreateSupplierOffering(c.Request.Context(), req)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "supplier_offering.create", "supplier_offering", item.ID, gin.H{"supplierId": item.SupplierID, "modelId": item.ModelID, "modeId": item.ModeID, "enabled": item.Enabled})
	response.Created(c, offeringDTO(*item))
}

func (h *AdminHandler) UpdateOffering(c *gin.Context) {
	var req store.SupplierOffering
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.UpdateSupplierOffering(c.Request.Context(), c.Param("id"), req)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "supplier_offering.update", "supplier_offering", item.ID, gin.H{"enabled": item.Enabled, "healthStatus": item.HealthStatus})
	response.OK(c, offeringDTO(*item))
}

func (h *AdminHandler) ListSupplierCosts(c *gin.Context) {
	page, pageSize, paged := adminPageQuery(c)
	if paged {
		items, total, err := h.Store.ListAdminSupplierCostRulesPage(c.Request.Context(), page, pageSize, adminCSVQuery(c.Query("executionIds")))
		if err != nil {
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
			return
		}
		out := make([]gin.H, 0, len(items))
		for _, item := range items {
			out = append(out, gin.H{"id": item.ID, "offeringId": item.OfferingID, "executionId": item.ExecutionID, "resolution": item.Resolution,
				"generateAudio": item.GenerateAudio, "peakPerSecond": item.PeakPerSecond, "offpeakPerSecond": item.OffpeakPerSecond,
				"currency": item.Currency, "version": item.Version, "status": item.Status})
		}
		response.OK(c, gin.H{"items": out, "total": total, "page": page, "pageSize": pageSize})
		return
	}
	items, err := h.Store.ListSupplierCostRules(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, item := range items {
		out = append(out, gin.H{"id": item.ID, "offeringId": item.OfferingID, "executionId": item.ExecutionID, "resolution": item.Resolution,
			"generateAudio": item.GenerateAudio, "peakPerSecond": item.PeakPerSecond, "offpeakPerSecond": item.OffpeakPerSecond,
			"currency": item.Currency, "version": item.Version, "status": item.Status})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) UpsertSupplierCost(c *gin.Context) {
	var req store.SupplierCostRule
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.UpsertSupplierCostRule(c.Request.Context(), req)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "supplier_cost.upsert", "supplier_cost", item.ID, gin.H{"offeringId": item.OfferingID, "executionId": item.ExecutionID, "resolution": item.Resolution, "generateAudio": item.GenerateAudio, "version": item.Version})
	response.OK(c, gin.H{"id": item.ID, "offeringId": item.OfferingID, "executionId": item.ExecutionID, "resolution": item.Resolution, "generateAudio": item.GenerateAudio,
		"peakPerSecond": item.PeakPerSecond, "offpeakPerSecond": item.OffpeakPerSecond, "version": item.Version, "status": item.Status})
}

func (h *AdminHandler) ListRetailPricing(c *gin.Context) {
	page, pageSize, paged := adminPageQuery(c)
	if paged {
		items, total, err := h.Store.ListAdminRetailPriceRulesPage(c.Request.Context(), page, pageSize)
		if err != nil {
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
			return
		}
		out := make([]gin.H, 0, len(items))
		for _, item := range items {
			out = append(out, gin.H{"id": item.ID, "modeId": item.ModeID, "modeName": item.ModeName,
				"modelId": item.ModelID, "modelName": item.ModelName, "carrierName": item.CarrierName, "resolution": item.Resolution,
				"generateAudio": item.GenerateAudio, "name": item.Name, "pricePerSecond": item.PricePerSecond, "version": item.Version, "status": item.Status})
		}
		response.OK(c, gin.H{"items": out, "total": total, "page": page, "pageSize": pageSize})
		return
	}
	items, err := h.Store.ListRetailPriceRules(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, item := range items {
		out = append(out, gin.H{"id": item.ID, "modeId": item.ModeID, "modeName": item.ModeName,
			"modelId": item.ModelID, "modelName": item.ModelName, "carrierName": item.CarrierName, "resolution": item.Resolution,
			"generateAudio": item.GenerateAudio, "name": item.Name, "pricePerSecond": item.PricePerSecond, "version": item.Version, "status": item.Status})
	}
	response.OK(c, gin.H{"items": out})
}

func (h *AdminHandler) UpsertRetailPricing(c *gin.Context) {
	var req store.RetailPriceRule
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.UpsertRetailPriceRule(c.Request.Context(), req)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "retail_price.upsert", "retail_price", item.ID, gin.H{"modeId": item.ModeID, "modelId": item.ModelID, "resolution": item.Resolution, "generateAudio": item.GenerateAudio, "version": item.Version})
	response.OK(c, gin.H{"id": item.ID, "modeId": item.ModeID, "modelId": item.ModelID, "pricePerSecond": item.PricePerSecond, "version": item.Version, "status": item.Status})
}

func (h *AdminHandler) CreateCarrier(c *gin.Context) {
	var req struct {
		Code        string `json:"code" binding:"required"`
		Name        string `json:"name" binding:"required"`
		Description string `json:"description"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.CreateCarrier(c.Request.Context(), req.Code, req.Name, req.Description)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "carrier.create", "carrier", item.ID, gin.H{"code": item.Code})
	response.Created(c, gin.H{"id": item.ID, "code": item.Code, "name": item.Name, "description": item.Description, "enabled": item.Enabled})
}

func (h *AdminHandler) UpdateCarrier(c *gin.Context) {
	var req struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Enabled     *bool   `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.UpdateCarrier(c.Request.Context(), c.Param("id"), req.Name, req.Description, req.Enabled)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "carrier.update", "carrier", item.ID, gin.H{"enabled": item.Enabled})
	response.OK(c, gin.H{"id": item.ID, "name": item.Name, "description": item.Description, "enabled": item.Enabled})
}

func (h *AdminHandler) UpdateModel(c *gin.Context) {
	var req struct {
		Name        *string `json:"name"`
		Description *string `json:"description"`
		Enabled     *bool   `json:"enabled"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	item, err := h.Store.UpdateModel(c.Request.Context(), c.Param("id"), req.Name, req.Description, req.Enabled)
	if err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "model.update", "model", item.ID, gin.H{"enabled": item.Enabled})
	response.OK(c, gin.H{"id": item.ID, "name": item.Name, "description": item.Description, "enabled": item.Enabled})
}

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

func (h *AdminHandler) ListTickets(c *gin.Context) {
	page, _ := strconv.Atoi(c.Query("page"))
	pageSize, _ := strconv.Atoi(c.Query("pageSize"))
	items, total, err := h.Store.ListAdminTickets(c.Request.Context(), page, pageSize)
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, t := range items {
		out = append(out, gin.H{
			"id": t.ID, "title": t.Title, "category": t.Category, "status": t.Status,
			"task": t.TaskRef, "user": t.UserName, "userEmail": t.UserEmail,
			"updated": t.UpdatedAt.Local().Format("01-02 15:04"),
		})
	}
	response.OK(c, gin.H{"items": out, "total": total})
}

func (h *AdminHandler) UpdateTicket(c *gin.Context) {
	var req struct {
		Status string `json:"status"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	if err := h.Store.UpdateTicketStatus(c.Request.Context(), c.Param("id"), req.Status); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		return
	}
	h.audit(c, "ticket.update", "ticket", c.Param("id"), gin.H{"status": req.Status})
	response.OK(c, gin.H{"id": c.Param("id"), "status": req.Status})
}

func (h *AdminHandler) ListAuditLogs(c *gin.Context) {
	limit, _ := strconv.Atoi(c.Query("limit"))
	items, err := h.Store.ListAdminAuditLogs(c.Request.Context(), limit)
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", err.Error())
		return
	}
	out := make([]gin.H, 0, len(items))
	for _, item := range items {
		actor := item.ActorName
		if actor == "" {
			actor = item.ActorEmail
		}
		out = append(out, gin.H{"id": item.ID, "time": item.CreatedAt, "operator": actor, "operatorEmail": item.ActorEmail,
			"action": item.Action, "targetType": item.TargetType, "target": item.TargetID, "details": item.Details})
	}
	response.OK(c, gin.H{"items": out})
}

func stringValue(value any) string {
	if text, ok := value.(string); ok {
		return text
	}
	return ""
}
