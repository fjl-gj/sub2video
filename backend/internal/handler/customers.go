package handler

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

func customerError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		response.Fail(c, 404, "NOT_FOUND", "客户不存在")
	case errors.Is(err, store.ErrCustomerEmailExists):
		response.Fail(c, 409, "EMAIL_EXISTS", err.Error())
	case errors.Is(err, store.ErrCustomerProtected):
		response.Fail(c, 409, "CUSTOMER_PROTECTED", err.Error())
	case errors.Is(err, store.ErrCustomerForbidden):
		response.Fail(c, 403, "FORBIDDEN", err.Error())
	case errors.Is(err, store.ErrCustomerInput):
		response.Fail(c, 400, "BAD_REQUEST", err.Error())
	default:
		_ = c.Error(err)
		response.Fail(c, 500, "INTERNAL", "客户操作未完成，请刷新后重试")
	}
}

func (h *AdminHandler) CreateCustomer(c *gin.Context) {
	var in struct {
		Email       string `json:"email" binding:"required,email,max=255"`
		DisplayName string `json:"displayName" binding:"required,max=64"`
		Password    string `json:"password" binding:"required,min=12,max=72"`
	}
	if c.ShouldBindJSON(&in) != nil || len(in.Password) > 72 {
		response.Fail(c, 400, "BAD_REQUEST", "请填写有效邮箱、昵称和12–72位密码")
		return
	}
	hash, err := auth.NewService(h.Store, h.Cfg).HashPassword(in.Password)
	if err != nil {
		customerError(c, err)
		return
	}
	item, err := h.Store.CreateAdminCustomer(c.Request.Context(), middleware.CurrentUserID(c), in.Email, hash, in.DisplayName)
	if err != nil {
		customerError(c, err)
		return
	}
	response.Created(c, gin.H{"customer": adminCustomerDTO(*item)})
}

func (h *AdminHandler) UpdateCustomer(c *gin.Context) {
	var in store.AdminCustomerPatch
	if c.ShouldBindJSON(&in) != nil {
		response.Fail(c, 400, "BAD_REQUEST", "客户资料无效")
		return
	}
	item, err := h.Store.UpdateAdminCustomer(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), in)
	if err != nil {
		customerError(c, err)
		return
	}
	response.OK(c, gin.H{"customer": adminCustomerDTO(*item)})
}

func (h *AdminHandler) ResetCustomerPassword(c *gin.Context) {
	var in struct {
		NewPassword string `json:"newPassword" binding:"required,min=12,max=72"`
	}
	if c.ShouldBindJSON(&in) != nil || len(in.NewPassword) > 72 {
		response.Fail(c, 400, "BAD_REQUEST", "请填写12–72位新密码")
		return
	}
	hash, err := auth.NewService(h.Store, h.Cfg).HashPassword(in.NewPassword)
	if err != nil {
		customerError(c, err)
		return
	}
	if err := h.Store.ResetAdminCustomerPassword(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), hash); err != nil {
		customerError(c, err)
		return
	}
	response.OK(c, gin.H{"ok": true})
}

func (h *AdminHandler) ListCustomers(c *gin.Context) {
	page, pageSize, paged := adminPageQuery(c)
	if !paged {
		page, pageSize = 1, 20
	}
	items, total, err := h.Store.ListAdminCustomersPage(c.Request.Context(), page, pageSize, strings.TrimSpace(c.Query("keyword")))
	if err != nil {
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", "客户列表暂时不可用，请稍后重试")
		return
	}
	list := make([]gin.H, 0, len(items))
	for _, item := range items {
		list = append(list, adminCustomerDTO(item))
	}
	c.Header("Cache-Control", "private, no-store")
	response.OK(c, gin.H{"items": list, "total": total, "page": page, "pageSize": pageSize})
}

func adminCustomerDTO(item store.AdminCustomer) gin.H {
	return gin.H{
		"id": item.ID, "email": item.Email, "displayName": item.DisplayName,
		"role": item.Role, "status": item.Status, "balance": item.Balance,
		"taskCount": item.TaskCount, "createdAt": item.CreatedAt.Format(time.RFC3339),
	}
}
