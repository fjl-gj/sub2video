package store

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

type CanvasContext struct {
	ProjectID    string `json:"projectId"`
	NodeID       string `json:"nodeId"`
	SourceNodeID string `json:"sourceNodeId,omitempty"`
	GroupID      string `json:"groupId,omitempty"`
}

func validateCanvasContext(projectID string, in *CanvasContext) error {
	if in == nil {
		return nil
	}
	if in.ProjectID != projectID || !directorIDPattern.MatchString(in.ProjectID) || !directorIDPattern.MatchString(in.NodeID) {
		return invalidImageRequest("画布来源项目或节点不正确")
	}
	for _, id := range []string{in.SourceNodeID, in.GroupID} {
		if id != "" && !directorIDPattern.MatchString(id) {
			return invalidImageRequest("画布来源编号不正确")
		}
	}
	if in.SourceNodeID == in.NodeID {
		return invalidImageRequest("画布节点不能引用自身")
	}
	return nil
}

func taskProjectSQL(alias string) string {
	return "COALESCE(NULLIF(" + alias + "input_snapshot->>'projectId','')," + alias + "project_public_id,'')"
}

func (s *Store) readCanvasContext(ctx context.Context, userID int64, id string) (string, *CanvasContext, error) {
	var project string
	var raw []byte
	err := s.routeDB().QueryRow(ctx, `SELECT `+taskProjectSQL("")+`,input_snapshot FROM generation_tasks WHERE public_id=$1 AND user_id=$2`, id, userID).Scan(&project, &raw)
	if err != nil {
		return "", nil, err
	}
	var in struct {
		CanvasContext *CanvasContext `json:"canvasContext"`
	}
	if err = json.Unmarshal(raw, &in); err != nil {
		return "", nil, err
	}
	return project, in.CanvasContext, nil
}

func bindCanvasVideo(ctx context.Context, tx pgx.Tx, userID int64, in *CanvasContext, taskID string) error {
	if in == nil {
		return nil
	}
	var internal int64
	if err := tx.QueryRow(ctx, `SELECT id FROM projects WHERE user_id=$1 AND public_id=$2 AND trashed_at IS NULL AND purged_at IS NULL FOR UPDATE`, userID, in.ProjectID).Scan(&internal); err != nil {
		return err
	}
	doc := CanvasDocument{ProjectID: in.ProjectID, Nodes: []CanvasNode{}, Viewport: CanvasViewport{Zoom: 1}}
	var raw []byte
	var revision int64
	err := tx.QueryRow(ctx, `SELECT revision,document FROM project_canvases WHERE project_id=$1 FOR UPDATE`, internal).Scan(&revision, &raw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if err == nil {
		if err = json.Unmarshal(raw, &doc); err != nil {
			return err
		}
	}
	node := CanvasNode{ID: in.NodeID, Type: "video", TaskID: taskID, X: 80, Y: 80, Width: 320, Height: 240, SourceNodeID: in.SourceNodeID, GroupID: in.GroupID}
	node.IsGroupOutput = in.GroupID != ""
	for _, source := range doc.Nodes {
		if source.GroupID == in.GroupID && source.IsGroupOutput {
			node.IsGroupOutput = false
		}
		if source.ID == in.SourceNodeID {
			node.X = source.X + source.Width + 48
			node.Y = source.Y
		}
	}
	found := false
	for i, existing := range doc.Nodes {
		if existing.ID != in.NodeID {
			continue
		}
		if existing.Type != "video" || existing.TaskID != "" || existing.AssetID != "" {
			return ErrCanvasConflict
		}
		node.X, node.Y = existing.X, existing.Y
		doc.Nodes[i] = node
		found = true
		break
	}
	if !found {
		doc.Nodes = append(doc.Nodes, node)
	}
	if err = ValidateCanvasDocument(&doc); err != nil {
		return err
	}
	doc.Revision = revision + 1
	doc.UpdatedAt = time.Now().UTC()
	raw, err = json.Marshal(doc)
	if err != nil {
		return err
	}
	if len(raw) > 1<<20 {
		return invalidImageRequest("画布内容超过限制")
	}
	_, err = tx.Exec(ctx, `INSERT INTO project_canvases(project_id,revision,document,updated_at) VALUES($1,$2,$3::jsonb,NOW()) ON CONFLICT(project_id) DO UPDATE SET revision=EXCLUDED.revision,document=EXCLUDED.document,updated_at=NOW()`, internal, doc.Revision, string(raw))
	return err
}
