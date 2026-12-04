package handler

import (
	"errors"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func (h *AdminHandler) IssueRedeemCode(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	var in store.RedeemCodeIssue
	if c.ShouldBindJSON(&in) != nil {
		response.Fail(c, 400, "BAD_REQUEST", "兑换码参数无效")
		return
	}
	out, err := h.Store.IssueRedeemCode(c.Request.Context(), middleware.CurrentUserID(c), in)
	if err != nil {
		redeemIssuanceError(c, err)
		return
	}
	if out.AlreadyIssued {
		response.OK(c, out)
		return
	}
	response.Created(c, out)
}

func (h *AdminHandler) RedeemIssuanceState(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	out, err := h.Store.GetRedeemIssuanceState(c.Request.Context(), middleware.CurrentUserID(c), c.Query("requestId"))
	if err != nil {
		redeemIssuanceError(c, err)
		return
	}
	response.OK(c, out)
}

func (h *AdminHandler) ResolveRedeemIssuance(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	var in store.RedeemIssueResolution
	if c.ShouldBindJSON(&in) != nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "请重新读取发放记录后处理")
		return
	}
	out, err := h.Store.ResolveRedeemCodeIssue(c.Request.Context(), middleware.CurrentUserID(c), c.Param("requestId"), in)
	if err != nil {
		redeemIssuanceError(c, err)
		return
	}
	response.OK(c, out)
}

func redeemIssuanceError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, store.ErrRedeemIssueInput):
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
	case errors.Is(err, store.ErrRedeemIssueConflict):
		response.Fail(c, http.StatusConflict, "REDEEM_ISSUE_CHANGED", "发放状态已变化，请重新读取并核对本次发放")
	case errors.Is(err, store.ErrCustomerForbidden):
		response.Fail(c, http.StatusForbidden, "FORBIDDEN", "仅可用管理员能够发放或核对兑换码")
	default:
		_ = c.Error(err)
		response.Fail(c, http.StatusInternalServerError, "ISSUANCE_UNAVAILABLE", "发放结果暂未确认，请重新读取发放记录后核对")
	}
}
