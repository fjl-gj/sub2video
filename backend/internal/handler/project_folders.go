package handler

import (
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/sbu2video/backend/internal/middleware"
	"github.com/sbu2video/backend/internal/response"
	"github.com/sbu2video/backend/internal/store"
)

type folderRequest struct {
	ParentPath      []string `json:"parentPath"`
	Path            []string `json:"path"`
	Name            string   `json:"name"`
	DestinationPath []string `json:"destinationPath"`
}

func folderError(c *gin.Context, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		response.Fail(c, 404, "NOT_FOUND", "作品或目录不存在")
	case errors.Is(err, store.ErrFolderInput):
		response.Fail(c, 400, "INVALID_FOLDER", err.Error())
	case errors.Is(err, store.ErrFolderProtected):
		response.Fail(c, 409, "FOLDER_PROTECTED", err.Error())
	case errors.Is(err, store.ErrFolderExists):
		response.Fail(c, 409, "FOLDER_EXISTS", err.Error())
	case errors.Is(err, store.ErrFolderNotEmpty):
		response.Fail(c, 409, "FOLDER_NOT_EMPTY", err.Error())
	default:
		_ = c.Error(err)
		response.Fail(c, 500, "INTERNAL", "目录操作未完成，请刷新后重试")
	}
}

func (h *ProjectHandler) CreateFolder(c *gin.Context) {
	var in folderRequest
	if c.ShouldBindJSON(&in) != nil {
		folderError(c, store.ErrFolderInput)
		return
	}
	folder, path, err := h.Store.CreateProjectFolder(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), in.ParentPath, in.Name)
	if err != nil {
		folderError(c, err)
		return
	}
	response.Created(c, gin.H{"path": path, "folder": folderDTO(*folder, c.Param("id"))})
}
func (h *ProjectHandler) RenameFolder(c *gin.Context) {
	var in folderRequest
	if c.ShouldBindJSON(&in) != nil {
		folderError(c, store.ErrFolderInput)
		return
	}
	folder, path, err := h.Store.RenameProjectFolder(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), in.Path, in.Name)
	if err != nil {
		folderError(c, err)
		return
	}
	response.OK(c, gin.H{"path": path, "folder": folderDTO(*folder, c.Param("id"))})
}
func (h *ProjectHandler) MoveFolder(c *gin.Context) {
	var in folderRequest
	if c.ShouldBindJSON(&in) != nil {
		folderError(c, store.ErrFolderInput)
		return
	}
	folder, path, err := h.Store.MoveProjectFolder(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), in.Path, in.DestinationPath)
	if err != nil {
		folderError(c, err)
		return
	}
	response.OK(c, gin.H{"path": path, "folder": folderDTO(*folder, c.Param("id"))})
}
func (h *ProjectHandler) DeleteFolder(c *gin.Context) {
	var in folderRequest
	if c.ShouldBindJSON(&in) != nil {
		folderError(c, store.ErrFolderInput)
		return
	}
	if err := h.Store.DeleteProjectFolder(c.Request.Context(), middleware.CurrentUserID(c), c.Param("id"), in.Path); err != nil {
		folderError(c, err)
		return
	}
	response.OK(c, gin.H{"ok": true, "path": in.Path[:len(in.Path)-1]})
}
