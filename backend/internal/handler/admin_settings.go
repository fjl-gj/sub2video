package handler

import (
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/response"
)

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
