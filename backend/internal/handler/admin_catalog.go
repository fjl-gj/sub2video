package handler

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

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
