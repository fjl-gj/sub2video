package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func (h *AdminHandler) GetVideoPricing(c *gin.Context) {
	settings, err := h.Store.GetVideoPricingSettings(c.Request.Context())
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", "视频定价读取失败，请重试")
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, settings)
}

func (h *AdminHandler) SaveVideoPricing(c *gin.Context) {
	var in store.VideoPricingSettings
	if err := c.ShouldBindJSON(&in); err != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "视频定价格式不正确")
		return
	}
	settings, err := h.Store.SaveVideoPricingSettings(c.Request.Context(), in)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrVideoPricingConflict):
			response.Fail(c, http.StatusConflict, "PRICE_CONFIG_CHANGED", err.Error())
		case errors.Is(err, store.ErrInvalidVideoPricing):
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		default:
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", "视频定价保存失败，请重新读取后核对")
		}
		return
	}
	h.audit(c, "video-pricing.update", "settings", "video", gin.H{
		"enabled": settings.Enabled, "revision": settings.Revision,
		"defaultMultiplier": settings.DefaultMultiplier, "modelOverrides": settings.ModelOverrides,
	})
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, settings)
}
