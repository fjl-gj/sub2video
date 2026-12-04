package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

const MaxProjectRoles = 30
const MaxProjectRoleImages = 9
const MaxProjectRolesBodyBytes = 256 << 10

var (
	ErrProjectRolesConflict = errors.New("角色资料已在其他页面更新，请重新读取后再保存")
	ErrProjectRolesInvalid  = errors.New("角色资料格式不正确")
	ErrProjectRoleReference = errors.New("角色引用的素材不存在、已移除或类型不符，请重新选择")
)

// ProjectRole stores stable identity and real media sources. Subject, Picture,
// Audio and S ordinals belong to one generation and are deliberately not saved.
type ProjectRole struct {
	ID               string          `json:"id"`
	Name             string          `json:"name"`
	Description      string          `json:"description"`
	VoiceDescription string          `json:"voiceDescription"`
	ImageSources     []SourceRefItem `json:"imageSources"`
	AudioSource      *SourceRefItem  `json:"audioSource,omitempty"`
}

type ProjectRoles struct {
	ProjectID string        `json:"projectId"`
	Revision  int64         `json:"revision"`
	Roles     []ProjectRole `json:"roles"`
	UpdatedAt time.Time     `json:"updatedAt"`
}

func projectRolesInvalid(reason string) error {
	return fmt.Errorf("%w：%s", ErrProjectRolesInvalid, reason)
}

// ValidateProjectRoles accepts profiles without pictures or uploaded audio.
// Native voice descriptions do not imply a reference-audio upload requirement.
func ValidateProjectRoles(roles []ProjectRole) error {
	if len(roles) > MaxProjectRoles {
		return projectRolesInvalid("每个项目最多保存30个角色")
	}
	seen := make(map[string]bool, len(roles))
	for _, role := range roles {
		if !directorIDPattern.MatchString(role.ID) || seen[role.ID] {
			return projectRolesInvalid("角色编号无效或重复")
		}
		seen[role.ID] = true
		if strings.TrimSpace(role.Name) == "" || utf8.RuneCountInString(role.Name) > 64 {
			return projectRolesInvalid("角色姓名不能为空且不能超过64字符")
		}
		if utf8.RuneCountInString(role.Description) > 1000 || utf8.RuneCountInString(role.VoiceDescription) > 500 {
			return projectRolesInvalid("人物说明不能超过1000字符，声线说明不能超过500字符")
		}
		if len(role.ImageSources) > MaxProjectRoleImages {
			return projectRolesInvalid("每个角色最多绑定9张参考图片")
		}
		images := make(map[SourceRefItem]bool, len(role.ImageSources))
		for _, source := range role.ImageSources {
			if (source.Type != "asset" && source.Type != "upload") || !directorIDPattern.MatchString(source.ID) || images[source] {
				return projectRolesInvalid("角色图片来源无效或重复")
			}
			images[source] = true
		}
		if source := role.AudioSource; source != nil {
			if source.Type != "upload" || !directorIDPattern.MatchString(source.ID) {
				return projectRolesInvalid("角色参考音频必须使用有效的上传素材")
			}
		}
	}
	return nil
}

func readProjectRoles(ctx context.Context, db routeQuerier, userID int64, projectID string, lock bool) (*ProjectRoles, error) {
	query := `SELECT public_id,role_bindings_revision,role_bindings,updated_at
FROM projects WHERE public_id=$1 AND user_id=$2 AND trashed_at IS NULL`
	if lock {
		query += ` FOR UPDATE`
	}
	out := &ProjectRoles{Roles: []ProjectRole{}}
	var raw []byte
	err := db.QueryRow(ctx, query, projectID, userID).Scan(&out.ProjectID, &out.Revision, &raw, &out.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(raw, &out.Roles); err != nil {
		return nil, err
	}
	if out.Roles == nil {
		out.Roles = []ProjectRole{}
	}
	for i := range out.Roles {
		if out.Roles[i].ImageSources == nil {
			out.Roles[i].ImageSources = []SourceRefItem{}
		}
	}
	return out, nil
}

// Reads keep existing profiles usable even if one source has since been
// removed. Applying or saving the stale source still requires fresh validation.
func (s *Store) GetProjectRoles(ctx context.Context, userID int64, projectID string) (*ProjectRoles, error) {
	return readProjectRoles(ctx, s.routeDB(), userID, projectID, false)
}

func (s *Store) SaveProjectRoles(ctx context.Context, userID int64, projectID string, expected int64, in []ProjectRole) (*ProjectRoles, error) {
	if expected < 0 {
		return nil, projectRolesInvalid("修订号不能小于0")
	}
	if err := ValidateProjectRoles(in); err != nil {
		return nil, err
	}
	roles := make([]ProjectRole, len(in))
	for i, role := range in {
		roles[i] = role
		roles[i].ImageSources = append([]SourceRefItem{}, role.ImageSources...)
	}
	raw, err := json.Marshal(roles)
	if err != nil {
		return nil, err
	}
	if len(raw) > MaxProjectRolesBodyBytes {
		return nil, projectRolesInvalid("角色资料内容过大")
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	out, err := readProjectRoles(ctx, tx, userID, projectID, true)
	if err != nil {
		return nil, err
	}
	if out.Revision != expected {
		return nil, ErrProjectRolesConflict
	}
	// Reuse the existing ownership/type checks, batching shared pictures so
	// one image containing several people may legitimately define several roles.
	images := make(map[SourceRefItem]bool)
	audios := make(map[SourceRefItem]bool)
	for _, role := range roles {
		for _, source := range role.ImageSources {
			images[source] = true
		}
		if role.AudioSource != nil {
			audios[*role.AudioSource] = true
		}
	}
	if err = validateDirectorReferences(ctx, tx, userID, images); err != nil {
		if errors.Is(err, ErrDirectorReference) {
			return nil, ErrProjectRoleReference
		}
		return nil, err
	}
	scoped := *s
	scoped.routeTx = tx
	for source := range audios {
		upload, err := scoped.GetUpload(ctx, userID, source.ID)
		if errors.Is(err, ErrNotFound) {
			return nil, ErrProjectRoleReference
		}
		if err != nil {
			return nil, err
		}
		if !isReferenceAudioMIME(upload.MimeType) {
			return nil, ErrProjectRoleReference
		}
	}
	if err = tx.QueryRow(ctx, `UPDATE projects
SET role_bindings=$1::jsonb,role_bindings_revision=role_bindings_revision+1,updated_at=NOW()
WHERE public_id=$2 AND user_id=$3 AND trashed_at IS NULL
RETURNING role_bindings_revision,updated_at`, string(raw), projectID, userID).Scan(&out.Revision, &out.UpdatedAt); err != nil {
		return nil, err
	}
	out.Roles = roles
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return out, nil
}
