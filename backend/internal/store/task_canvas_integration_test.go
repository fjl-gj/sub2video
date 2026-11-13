package store

import (
	"errors"
	"testing"
)

func TestCanvasVideoCreationBindsSameTransactionAndReplayIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	project, err := env.store.CreateProject(env.ctx, user.ID, "图片接视频", "", false)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := env.store.SaveCanvas(env.ctx, user.ID, project.ID, 0, CanvasDocument{Nodes: []CanvasNode{{ID: "source_one", Type: "text", X: 10, Y: 20, Width: 200, Height: 100, Text: "原始创意"}}, Viewport: CanvasViewport{Zoom: 1}})
	if err != nil {
		t.Fatal(err)
	}
	textMode, _, _, model := testCatalogIDs(t, env)
	in := DirectTaskInput{DirectRouteRequest: seededDirectRequest(textMode, model), ClientRequestID: "canvas_video_request_one", Prompt: "A stable test scene", ProjectID: project.ID, CanvasContext: &CanvasContext{ProjectID: project.ID, NodeID: "video_one", SourceNodeID: "source_one", GroupID: "group_one"}}
	created, err := env.store.CreateTaskDirect(env.ctx, user.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	updated, err := env.store.GetCanvas(env.ctx, user.ID, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.Revision != doc.Revision+1 || len(updated.Nodes) != 2 || updated.Nodes[1].TaskID != created.Task.ID || updated.Nodes[1].Type != "video" || updated.Nodes[1].SourceNodeID != "source_one" {
		t.Fatalf("missing committed video node: %+v", updated)
	}
	replay, err := env.store.CreateTaskDirect(env.ctx, user.ID, in)
	if err != nil || !replay.AlreadyDone || replay.Task.ID != created.Task.ID || replay.Task.CanvasContext == nil || replay.Task.CanvasContext.NodeID != "video_one" {
		t.Fatalf("context replay: %+v %v", replay, err)
	}
	again, err := env.store.GetCanvas(env.ctx, user.ID, project.ID)
	if err != nil || again.Revision != updated.Revision {
		t.Fatalf("replay wrote canvas: %+v %v", again, err)
	}
	var orders int
	if err = env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1`, user.ID).Scan(&orders); err != nil || orders != 1 {
		t.Fatalf("duplicate charge %d %v", orders, err)
	}
	in.ClientRequestID = "canvas_video_request_conflict"
	if _, err = env.store.CreateTaskDirect(env.ctx, user.ID, in); !errors.Is(err, ErrCanvasConflict) {
		t.Fatalf("occupied target accepted: %v", err)
	}
	if err = env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1`, user.ID).Scan(&orders); err != nil || orders != 1 {
		t.Fatalf("conflict charged %d %v", orders, err)
	}
}

func TestCanvasImageContextDoesNotRaceDocumentRevisionIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user, project, settings := imageFixture(t, env)
	doc, err := env.store.SaveCanvas(env.ctx, user.ID, project, 0, CanvasDocument{Nodes: []CanvasNode{}, Viewport: CanvasViewport{Zoom: 1}})
	if err != nil {
		t.Fatal(err)
	}
	in := imageInput(project, settings.Revision, "image_canvas_snapshot_context")
	in.CanvasContext = &CanvasContext{ProjectID: project, NodeID: "image_one", GroupID: "group_one"}
	created, err := env.store.CreateImageTask(env.ctx, user.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	if created.Task.CanvasContext == nil || created.Task.CanvasContext.NodeID != "image_one" {
		t.Fatalf("context missing: %+v", created.Task)
	}
	current, err := env.store.GetCanvas(env.ctx, user.ID, project)
	if err != nil || current.Revision != doc.Revision || len(current.Nodes) != 0 {
		t.Fatalf("image submission raced client document: %+v %v", current, err)
	}
	other, err := env.store.CreateProject(env.ctx, user.ID, "其他项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	items, total, _, err := env.store.ListTasksMatching(env.ctx, user.ID, "全部", 1, 20, "", "image", other.ID)
	if err != nil || total != 0 || len(items) != 0 {
		t.Fatalf("other project leaked history: %v %d %v", items, total, err)
	}
	items, total, _, err = env.store.ListTasksMatching(env.ctx, user.ID, "全部", 1, 20, "", "image", project)
	if err != nil || total != 1 || items[0].ProjectID != project {
		t.Fatalf("project history lost origin: %v %d %v", items, total, err)
	}
}
