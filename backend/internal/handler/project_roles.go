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

func respondProjectRolesError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		response.Fail(c, http.StatusNotFound, "NOT_FOUND", "项目不存在或已移入回收站")
	case errors.Is(err, store.ErrProjectRolesConflict):
		response.Fail(c, http.StatusConflict, "PROJECT_ROLES_CONFLICT", err.Error())
	case errors.Is(err, store.ErrProjectRolesInvalid):
		response.Fail(c, http.StatusBadRequest, "PROJECT_ROLES_INVALID", err.Error())
	case errors.Is(err, store.ErrProjectRoleReference):
		response.Fail(c, http.StatusBadRequest, "PROJECT_ROLE_REFERENCE_INVALID", err.Error())
	default:
		response.Fail(c, http.StatusInternalServerError, "INTERNAL", "角色资料暂时不可用，请稍后重试")
	}
}

func (h *ProjectHandler) GetProjectRoles(c *gin.Context) {
	roles, err := h.Store.GetProjectRoles(c.Request.Context(), middleware.CurrentUser(c).ID, c.Param("id"))
	if err != nil {
		respondProjectRolesError(c, err)
		return
	}
	response.OK(c, roles)
}

func (h *ProjectHandler) SaveProjectRoles(c *gin.Context) {
	var req struct {
		ExpectedRevision *int64               `json:"expectedRevision"`
		Roles            *[]store.ProjectRole `json:"roles"`
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, store.MaxProjectRolesBodyBytes)
	decoder := json.NewDecoder(c.Request.Body)
	decoder.DisallowUnknownFields()
	err := decoder.Decode(&req)
	if err == nil {
		var extra any
		err = decoder.Decode(&extra)
		if errors.Is(err, io.EOF) {
			err = nil
		} else if err == nil {
			err = errors.New("extra JSON content")
		}
	}
	if err != nil {
		var oversized *http.MaxBytesError
		if errors.As(err, &oversized) {
			response.Fail(c, http.StatusRequestEntityTooLarge, "REQUEST_TOO_LARGE", "角色资料请求不能超过256KB")
		} else {
			response.Fail(c, http.StatusBadRequest, "PROJECT_ROLES_INVALID", "角色资料请求格式不正确")
		}
		return
	}
	if req.ExpectedRevision == nil || req.Roles == nil {
		response.Fail(c, http.StatusBadRequest, "PROJECT_ROLES_INVALID", "请提交修订号和角色列表")
		return
	}
	roles, err := h.Store.SaveProjectRoles(c.Request.Context(), middleware.CurrentUser(c).ID, c.Param("id"), *req.ExpectedRevision, *req.Roles)
	if err != nil {
		respondProjectRolesError(c, err)
		return
	}
	response.OK(c, roles)
}
