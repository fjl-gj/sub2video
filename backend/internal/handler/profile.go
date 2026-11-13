package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func (h *AuthHandler) UpdateProfile(c *gin.Context) {
	user := middleware.CurrentUser(c)
	if user == nil {
		response.Fail(c, http.StatusUnauthorized, "UNAUTHORIZED", "请先登录")
		return
	}
	var req struct {
		DisplayName *string `json:"displayName"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&req); err != nil || req.DisplayName == nil {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "请仅提交有效的昵称")
		return
	}
	if err := decoder.Decode(new(any)); !errors.Is(err, io.EOF) {
		response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", "请求格式无效")
		return
	}
	updated, err := h.Store.UpdateProfile(c.Request.Context(), user.ID, user.TokenVersion, *req.DisplayName)
	if err != nil {
		switch {
		case errors.Is(err, store.ErrInvalidProfileDisplayName):
			response.Fail(c, http.StatusBadRequest, "BAD_REQUEST", err.Error())
		case errors.Is(err, store.ErrAuthStateChanged):
			response.Fail(c, http.StatusUnauthorized, "AUTH_STATE_CHANGED", "登录状态已变化，请重新登录")
		default:
			response.Fail(c, http.StatusInternalServerError, "INTERNAL", "个人资料保存失败，请重试")
		}
		return
	}
	response.OK(c, gin.H{
		"id": updated.PublicID, "email": updated.Email,
		"displayName": updated.DisplayName, "createdAt": updated.CreatedAt,
	})
}
