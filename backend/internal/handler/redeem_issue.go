package handler

import (
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func (h *AdminHandler) IssueRedeemCode(c *gin.Context) {
	var in store.RedeemCodeIssue
	if c.ShouldBindJSON(&in) != nil {
		response.Fail(c, 400, "BAD_REQUEST", "兑换码参数无效")
		return
	}
	out, err := h.Store.IssueRedeemCode(c.Request.Context(), middleware.CurrentUserID(c), in)
	if err != nil {
		if errors.Is(err, store.ErrRedeemIssueInput) {
			response.Fail(c, 400, "BAD_REQUEST", err.Error())
		} else {
			customerError(c, err)
		}
		return
	}
	c.Header("Cache-Control", "private, no-store")
	response.Created(c, out)
}
