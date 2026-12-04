package handler

import (
	"errors"
	"net/http"
	"strings"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func adminFinanceError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		response.Fail(c, http.StatusNotFound, "NOT_FOUND", "客户或兑换码不存在")
	case errors.Is(err, store.ErrCustomerForbidden):
		response.Fail(c, http.StatusForbidden, "FORBIDDEN", "仅可用管理员能够查看或处理账务")
	case errors.Is(err, store.ErrAdminFinanceInput):
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
	default:
		_ = c.Error(err)
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", "账务操作未完成，请刷新后重试")
	}
}

func (h *AdminHandler) CustomerTransactions(c *gin.Context) {
	page, pageSize, _ := adminPageQuery(c)
	out, err := h.Store.ListAdminCustomerTransactions(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), page, pageSize)
	if err != nil {
		adminFinanceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, out)
}

func (h *AdminHandler) ListRedeemCodes(c *gin.Context) {
	page, pageSize, _ := adminPageQuery(c)
	out, err := h.Store.ListAdminRedeemCodes(c.Request.Context(), middleware.CurrentUserID(c), page, pageSize, strings.TrimSpace(c.Query("status")), strings.TrimSpace(c.Query("keyword")))
	if err != nil {
		adminFinanceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, out)
}

func (h *AdminHandler) RedeemCodeUses(c *gin.Context) {
	page, pageSize, _ := adminPageQuery(c)
	out, err := h.Store.ListAdminRedeemUses(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), page, pageSize)
	if err != nil {
		adminFinanceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, out)
}

func (h *AdminHandler) RevokeRedeemCode(c *gin.Context) {
	out, err := h.Store.RevokeAdminRedeemCode(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"))
	if err != nil {
		adminFinanceError(c, err)
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, out)
}
