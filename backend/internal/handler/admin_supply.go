package handler

import (
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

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
