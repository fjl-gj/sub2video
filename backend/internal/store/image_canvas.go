package store

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

var ErrCanvasConflict = errors.New("画布已在其他页面更新，请重新加载后再保存")

type CanvasNode struct {
	ID              string  `json:"id"`
	Type            string  `json:"type"`
	X               float64 `json:"x"`
	Y               float64 `json:"y"`
	Width           float64 `json:"width"`
	Height          float64 `json:"height"`
	AssetID         string  `json:"assetId,omitempty"`
	AssetProjectID  string  `json:"assetProjectId,omitempty"`
	TaskID          string  `json:"taskId,omitempty"`
	Text            string  `json:"text,omitempty"`
	ClientRequestID string  `json:"clientRequestId,omitempty"`
	SourceNodeID    string  `json:"sourceNodeId,omitempty"`
	GroupID         string  `json:"groupId,omitempty"`
	IsGroupOutput   bool    `json:"isGroupOutput,omitempty"`
}
type CanvasViewport struct {
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
	Zoom float64 `json:"zoom"`
}
type CanvasDraft struct {
	Prompt     string     `json:"prompt"`
	ModelID    string     `json:"modelId"`
	Size       string     `json:"size"`
	Quality    string     `json:"quality"`
	SourceMeta SourceMeta `json:"sourceMeta"`
}
type CanvasDocument struct {
	ProjectID string         `json:"projectId"`
	Revision  int64          `json:"revision"`
	Nodes     []CanvasNode   `json:"nodes"`
	Viewport  CanvasViewport `json:"viewport"`
	Draft     *CanvasDraft   `json:"draft,omitempty"`
	UpdatedAt time.Time      `json:"updatedAt"`
}

func finiteCanvas(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0) && math.Abs(v) <= 1000000
}
func ValidateCanvasDocument(doc *CanvasDocument) error {
	if len(doc.Nodes) > 200 || !finiteCanvas(doc.Viewport.X) || !finiteCanvas(doc.Viewport.Y) || math.IsNaN(doc.Viewport.Zoom) || doc.Viewport.Zoom < 0.1 || doc.Viewport.Zoom > 4 {
		return errors.New("画布大小或缩放参数不正确")
	}
	seen := map[string]bool{}
	outputs := map[string]bool{}
	for _, n := range doc.Nodes {
		if !directorIDPattern.MatchString(n.ID) || seen[n.ID] || !finiteCanvas(n.X) || !finiteCanvas(n.Y) || !finiteCanvas(n.Width) || !finiteCanvas(n.Height) || n.Width < 1 || n.Height < 1 || n.Width > 8192 || n.Height > 8192 {
			return errors.New("画布卡片位置或大小不正确")
		}
		seen[n.ID] = true
		for _, id := range []string{n.SourceNodeID, n.GroupID} {
			if id != "" && !directorIDPattern.MatchString(id) {
				return errors.New("画布来源或分组编号不正确")
			}
		}
		if n.SourceNodeID == n.ID {
			return errors.New("画布节点不能引用自身")
		}
		if n.IsGroupOutput {
			if n.GroupID == "" || outputs[n.GroupID] {
				return errors.New("每组只能选择一个当前输出")
			}
			outputs[n.GroupID] = true
		}
		if n.Type != "image" && n.Type != "video" && n.Type != "text" {
			return errors.New("画布卡片类型不正确")
		}
		if utf8.RuneCountInString(n.Text) > 4000 || len(n.ClientRequestID) > 128 {
			return errors.New("画布内容过长")
		}
		for _, id := range []string{n.AssetID, n.TaskID} {
			if id != "" && !directorIDPattern.MatchString(id) {
				return errors.New("画布素材编号不正确")
			}
		}
		if n.AssetProjectID != "" && (n.AssetID == "" || !directorIDPattern.MatchString(n.AssetProjectID)) {
			return errors.New("画布素材来源项目不正确")
		}
	}
	if doc.Draft != nil {
		d := doc.Draft
		if utf8.RuneCountInString(d.Prompt) > 4000 || len(d.ModelID) > 128 || len(d.Size) > 32 || len(d.Quality) > 16 || d.SourceMeta.First != nil || d.SourceMeta.Last != nil || len(d.SourceMeta.Extras) > 0 || d.SourceMeta.HasReferenceAudio() || len(d.SourceMeta.Refs) > 4 {
			return errors.New("创作草稿格式不正确")
		}
		for _, r := range d.SourceMeta.Refs {
			if (r.Type != "asset" && r.Type != "upload") || !directorIDPattern.MatchString(r.ID) {
				return errors.New("草稿参考素材格式不正确")
			}
		}
	}
	return nil
}
func (s *Store) GetCanvas(ctx context.Context, userID int64, projectID string) (*CanvasDocument, error) {
	var projectInternal int64
	err := s.Pool.QueryRow(ctx, `SELECT id FROM projects WHERE public_id=$1 AND user_id=$2 AND trashed_at IS NULL`, projectID, userID).Scan(&projectInternal)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	out := &CanvasDocument{ProjectID: projectID, Nodes: []CanvasNode{}, Viewport: CanvasViewport{Zoom: 1}}
	var raw []byte
	err = s.Pool.QueryRow(ctx, `SELECT revision,document,updated_at FROM project_canvases WHERE project_id=$1`, projectInternal).Scan(&out.Revision, &raw, &out.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(raw, out); err != nil {
		return nil, err
	}
	out.ProjectID = projectID
	// Old canvas documents contain asset IDs without their source project.
	// Resolve only owned assets for this response; reading must not revise or
	// persist the project document. Duplicate cards share the same lookup.
	sources := make(map[string]string)
	for i := range out.Nodes {
		node := &out.Nodes[i]
		if node.AssetID == "" || node.AssetProjectID != "" {
			continue
		}
		source, resolved := sources[node.AssetID]
		if !resolved {
			_, source, err = s.FindUserAsset(ctx, userID, node.AssetID)
			if err != nil && !errors.Is(err, ErrNotFound) {
				return nil, err
			}
			if errors.Is(err, ErrNotFound) {
				source = ""
			}
			sources[node.AssetID] = source
		}
		if source != "" {
			node.AssetProjectID = source
		}
	}
	return out, nil
}
func (s *Store) SaveCanvas(ctx context.Context, userID int64, projectID string, expected int64, in CanvasDocument) (*CanvasDocument, error) {
	if err := ValidateCanvasDocument(&in); err != nil {
		return nil, invalidImageRequest(err.Error())
	}
	if expected < 0 {
		return nil, ErrCanvasConflict
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var id int64
	if err = tx.QueryRow(ctx, `SELECT id FROM projects WHERE public_id=$1 AND user_id=$2 AND trashed_at IS NULL FOR UPDATE`, projectID, userID).Scan(&id); errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var current int64
	err = tx.QueryRow(ctx, `SELECT revision FROM project_canvases WHERE project_id=$1 FOR UPDATE`, id).Scan(&current)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if expected != current {
		return nil, ErrCanvasConflict
	}
	scoped := *s
	scoped.routeTx = tx
	for i := range in.Nodes {
		n := &in.Nodes[i]
		if n.AssetID != "" {
			item, sourceProjectID, e := scoped.FindUserAsset(ctx, userID, n.AssetID)
			if e != nil && !errors.Is(e, ErrNotFound) {
				return nil, e
			}
			if e != nil || item.Type != n.Type {
				return nil, invalidImageRequest("画布引用的素材不存在或无权访问")
			}
			if n.AssetProjectID != "" && n.AssetProjectID != sourceProjectID {
				return nil, invalidImageRequest("素材来源项目不一致，请重新选择素材")
			}
			n.AssetProjectID = sourceProjectID
		}
		if n.TaskID != "" {
			var kind string
			e := tx.QueryRow(ctx, `SELECT task_kind FROM generation_tasks WHERE public_id=$1 AND user_id=$2`, n.TaskID, userID).Scan(&kind)
			if e != nil && !errors.Is(e, pgx.ErrNoRows) {
				return nil, e
			}
			if e != nil || kind != n.Type {
				return nil, invalidImageRequest("画布引用的任务不存在或无权访问")
			}
		}
	}
	if in.Draft != nil {
		for _, r := range in.Draft.SourceMeta.Refs {
			if err = scoped.validateImageReference(ctx, userID, r); err != nil {
				return nil, err
			}
		}
	}
	in.ProjectID = projectID
	in.Revision = current + 1
	in.UpdatedAt = time.Now().UTC()
	raw, _ := json.Marshal(in)
	if len(raw) > 1<<20 {
		return nil, invalidImageRequest("画布最多保存1MB内容")
	}
	_, err = tx.Exec(ctx, `INSERT INTO project_canvases(project_id,revision,document,updated_at) VALUES($1,$2,$3::jsonb,NOW()) ON CONFLICT(project_id) DO UPDATE SET revision=EXCLUDED.revision,document=EXCLUDED.document,updated_at=NOW()`, id, in.Revision, string(raw))
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &in, nil
}
