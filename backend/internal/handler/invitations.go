package handler

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/gin-gonic/gin/binding"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

const invitationBodyLimit = 16 * 1024

func decodeInvitationRequest(c *gin.Context, req any) bool {
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, invitationBodyLimit)
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	err := decoder.Decode(req)
	if err == nil {
		var extra any
		err = decoder.Decode(&extra)
		if errors.Is(err, io.EOF) {
			err = binding.Validator.ValidateStruct(req)
		} else if err == nil {
			err = errors.New("extra JSON content")
		}
	}
	if err != nil {
		var oversized *http.MaxBytesError
		if errors.As(err, &oversized) {
			response.Fail(c, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "邀请请求不能超过16KB")
		} else {
			response.Fail(c, http.StatusBadRequest, "INVITATION_INVALID_INPUT", "邀请请求格式不正确，请检查填写内容")
		}
		return false
	}
	return true
}

func respondInvitationDomainError(c *gin.Context, err error) bool {
	switch {
	case errors.Is(err, store.ErrInviteInput):
		response.Fail(c, http.StatusBadRequest, "INVITATION_INVALID_INPUT", "邀请信息不正确，请检查名称、邮箱、额度、次数和有效期")
	case errors.Is(err, store.ErrInviteRequired):
		response.Fail(c, http.StatusBadRequest, "INVITATION_REQUIRED", "请输入邀请码")
	case errors.Is(err, store.ErrInviteInvalid):
		response.Fail(c, http.StatusBadRequest, "INVITATION_INVALID", "邀请码无效、已过期、已用完或不适用于此邮箱")
	case errors.Is(err, store.ErrInviteForbidden):
		response.Fail(c, http.StatusForbidden, "INVITATION_FORBIDDEN", "无权操作此邀请")
	case errors.Is(err, store.ErrInviteLimit):
		response.Fail(c, http.StatusConflict, "INVITATION_LIMIT", "可邀请名额已用完")
	case errors.Is(err, store.ErrInviteDisabled):
		response.Fail(c, http.StatusForbidden, "INVITATION_DISABLED", "用户邀请暂未开放")
	default:
		return false
	}
	return true
}

func respondInvitationError(c *gin.Context, err error) {
	if respondInvitationDomainError(c, err) {
		return
	}
	if errors.Is(err, store.ErrNotFound) {
		response.Fail(c, http.StatusNotFound, "INVITATION_NOT_FOUND", "邀请不存在")
		return
	}
	response.Fail(c, http.StatusServiceUnavailable, "INVITATION_UNAVAILABLE", "邀请服务暂时不可用，请稍后重试")
}

func invitationPage(c *gin.Context) (int, int) {
	page, pageSize, paged := adminPageQuery(c)
	if !paged {
		return 1, 20
	}
	return page, pageSize
}

func (h *AdminHandler) InvitationSettings(c *gin.Context) {
	policy, err := h.Store.GetInvitationPolicy(c.Request.Context())
	if err != nil {
		respondInvitationError(c, err)
		return
	}
	response.OK(c, policy)
}

func (h *AdminHandler) UpdateInvitationSettings(c *gin.Context) {
	// All fields are required so a partial update cannot accidentally reopen
	// registration or replace an administrator's configured allowance.
	var req struct {
		Required           *bool    `json:"required"`
		UserInvitesEnabled *bool    `json:"userInvitesEnabled"`
		UserInviteLimit    *int     `json:"userInviteLimit"`
		UserInviteCredit   *float64 `json:"userInviteCredit"`
		UserInviteDays     *int     `json:"userInviteDays"`
	}
	if !decodeInvitationRequest(c, &req) {
		return
	}
	if req.Required == nil || req.UserInvitesEnabled == nil || req.UserInviteLimit == nil || req.UserInviteCredit == nil || req.UserInviteDays == nil {
		response.Fail(c, http.StatusBadRequest, "INVITATION_INVALID_INPUT", "请提交完整的邀请设置")
		return
	}
	policy := store.InvitationPolicy{
		Required: *req.Required, UserInvitesEnabled: *req.UserInvitesEnabled,
		UserInviteLimit: *req.UserInviteLimit, UserInviteCredit: *req.UserInviteCredit, UserInviteDays: *req.UserInviteDays,
	}
	if err := h.Store.SaveInvitationPolicy(c.Request.Context(), middleware.CurrentUserID(c), policy); err != nil {
		respondInvitationError(c, err)
		return
	}
	response.OK(c, policy)
}

func (h *AdminHandler) ListInvitations(c *gin.Context) {
	listInvitations(c, h.Store, true)
}

func (h *ClientHandler) ListInvitations(c *gin.Context) {
	listInvitations(c, h.Store, false)
}

func listInvitations(c *gin.Context, st *store.Store, admin bool) {
	page, size := invitationPage(c)
	result, err := st.ListInvitations(c.Request.Context(), middleware.CurrentUserID(c), admin, page, size)
	if err != nil {
		respondInvitationError(c, err)
		return
	}
	response.OK(c, result)
}

func (h *AdminHandler) CreateInvitation(c *gin.Context) {
	var req struct {
		Label     string     `json:"label" binding:"max=100"`
		Email     string     `json:"email" binding:"omitempty,email,max=254"`
		MaxUses   int        `json:"maxUses"`
		Credit    float64    `json:"credit"`
		ExpiresAt *time.Time `json:"expiresAt"`
	}
	if !decodeInvitationRequest(c, &req) {
		return
	}
	if req.ExpiresAt == nil {
		response.Fail(c, http.StatusBadRequest, "INVITATION_INVALID_INPUT", "请设置邀请码有效期")
		return
	}
	issued, err := h.Store.IssueInvitation(c.Request.Context(), middleware.CurrentUserID(c), store.InvitationIssue{
		Label: req.Label, Email: req.Email, MaxUses: req.MaxUses, Credit: req.Credit, ExpiresAt: *req.ExpiresAt,
	})
	if err != nil {
		respondInvitationError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	response.Created(c, issued)
}

func (h *ClientHandler) CreateInvitation(c *gin.Context) {
	// Personal invitations only accept descriptive fields. All quota, credit
	// and expiry values come from the current administrator policy.
	var req struct {
		Label string `json:"label" binding:"max=100"`
		Email string `json:"email" binding:"omitempty,email,max=254"`
	}
	if !decodeInvitationRequest(c, &req) {
		return
	}
	issued, err := h.Store.IssuePersonalInvitation(c.Request.Context(), middleware.CurrentUserID(c), store.InvitationIssue{Label: req.Label, Email: req.Email})
	if err != nil {
		respondInvitationError(c, err)
		return
	}
	c.Header("Cache-Control", "no-store")
	response.Created(c, issued)
}

func (h *AdminHandler) RevokeInvitation(c *gin.Context) {
	revokeInvitation(c, h.Store, true)
}

func (h *ClientHandler) RevokeInvitation(c *gin.Context) {
	revokeInvitation(c, h.Store, false)
}

func revokeInvitation(c *gin.Context, st *store.Store, admin bool) {
	if err := st.RevokeInvitation(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), admin); err != nil {
		respondInvitationError(c, err)
		return
	}
	response.OK(c, gin.H{"status": "revoked"})
}

func (h *AdminHandler) InvitationUses(c *gin.Context) {
	listInvitationUses(c, h.Store, true)
}

func (h *ClientHandler) InvitationUses(c *gin.Context) {
	listInvitationUses(c, h.Store, false)
}

func listInvitationUses(c *gin.Context, st *store.Store, admin bool) {
	page, size := invitationPage(c)
	result, err := st.ListInvitationUses(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), admin, page, size)
	if err != nil {
		respondInvitationError(c, err)
		return
	}
	response.OK(c, result)
}
