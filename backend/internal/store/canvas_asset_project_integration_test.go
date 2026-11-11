package store

import (
	"encoding/json"
	"errors"
	"testing"
)

func TestCanvasAssetSourceProjectIsValidatedAndFilledIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	owner, err := env.store.CreateUserWithWallet(env.ctx, "canvas-source-owner@example.test", "unused", "Owner", "Owner", 10)
	if err != nil {
		t.Fatal(err)
	}
	targetID, err := env.store.ResolveCurrentProjectID(env.ctx, owner.ID)
	if err != nil {
		t.Fatal(err)
	}
	source, err := env.store.CreateProject(env.ctx, owner.ID, "Image source", "", false)
	if err != nil {
		t.Fatal(err)
	}
	assetID := NewAssetID()
	if _, _, err = env.store.AddProjectFile(env.ctx, owner.ID, source.ID, []string{"资产", "素材"}, FsItem{ID: assetID, Name: "source.png", Type: "image", MimeType: "image/png", RemoteURL: "https://objects.example.test/source.png"}); err != nil {
		t.Fatal(err)
	}
	doc := CanvasDocument{Nodes: []CanvasNode{{ID: "source_image", Type: "image", X: 0, Y: 0, Width: 240, Height: 160, AssetID: assetID}}, Viewport: CanvasViewport{Zoom: 1}}
	saved, err := env.store.SaveCanvas(env.ctx, owner.ID, targetID, 0, doc)
	if err != nil || saved.Revision != 1 || saved.Nodes[0].AssetProjectID != source.ID {
		t.Fatalf("server did not fill the actual cross-project source: %+v %v", saved, err)
	}
	loaded, err := env.store.GetCanvas(env.ctx, owner.ID, targetID)
	if err != nil || loaded.Nodes[0].AssetProjectID != source.ID {
		t.Fatal("asset source project was not persisted", err)
	}
	loaded.Nodes[0].AssetProjectID = source.ID
	saved, err = env.store.SaveCanvas(env.ctx, owner.ID, targetID, 1, *loaded)
	if err != nil || saved.Revision != 2 {
		t.Fatal("valid explicit source project rejected", err)
	}
	saved.Nodes[0].AssetProjectID = targetID
	if _, err = env.store.SaveCanvas(env.ctx, owner.ID, targetID, 2, *saved); !errors.Is(err, ErrInvalidImageRequest) {
		t.Fatalf("forged source project must be a definite bad request: %v", err)
	}
	other, err := env.store.CreateUserWithWallet(env.ctx, "canvas-source-other@example.test", "unused", "Other", "Other", 10)
	if err != nil {
		t.Fatal(err)
	}
	foreignID, err := env.store.ResolveCurrentProjectID(env.ctx, other.ID)
	if err != nil {
		t.Fatal(err)
	}
	foreignAsset := NewAssetID()
	if _, _, err = env.store.AddProjectFile(env.ctx, other.ID, foreignID, []string{"资产", "素材"}, FsItem{ID: foreignAsset, Name: "foreign.png", Type: "image", MimeType: "image/png"}); err != nil {
		t.Fatal(err)
	}
	saved.Nodes[0].AssetID = foreignAsset
	saved.Nodes[0].AssetProjectID = foreignID
	if _, err = env.store.SaveCanvas(env.ctx, owner.ID, targetID, 2, *saved); !errors.Is(err, ErrInvalidImageRequest) {
		t.Fatalf("cross-owner source asset accepted: %v", err)
	}
	unchanged, err := env.store.GetCanvas(env.ctx, owner.ID, targetID)
	if err != nil || unchanged.Revision != 2 || unchanged.Nodes[0].AssetID != assetID || unchanged.Nodes[0].AssetProjectID != source.ID {
		t.Fatal("rejected source modified the canvas", err)
	}
	legacy := CanvasDocument{ProjectID: targetID, Revision: 2, UpdatedAt: unchanged.UpdatedAt, Viewport: CanvasViewport{Zoom: 1}, Nodes: []CanvasNode{
		{ID: "legacy_one", Type: "image", Width: 240, Height: 160, AssetID: assetID},
		{ID: "legacy_duplicate", Type: "image", X: 300, Width: 240, Height: 160, AssetID: assetID},
		{ID: "legacy_foreign", Type: "image", X: 600, Width: 240, Height: 160, AssetID: foreignAsset},
		{ID: "legacy_missing", Type: "image", X: 900, Width: 240, Height: 160, AssetID: "ast_missing_fixture"},
	}}
	legacyRaw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = env.pool.Exec(env.ctx, `UPDATE project_canvases SET document=$2::jsonb WHERE project_id=(SELECT id FROM projects WHERE public_id=$1)`, targetID, string(legacyRaw)); err != nil {
		t.Fatal(err)
	}
	snapshot := func() (int64, string, string) {
		t.Helper()
		var revision int64
		var document, updated string
		if e := env.pool.QueryRow(env.ctx, `SELECT revision,document::text,updated_at::text FROM project_canvases WHERE project_id=(SELECT id FROM projects WHERE public_id=$1)`, targetID).Scan(&revision, &document, &updated); e != nil {
			t.Fatal(e)
		}
		return revision, document, updated
	}
	beforeRevision, beforeDocument, beforeUpdated := snapshot()
	legacyRead, err := env.store.GetCanvas(env.ctx, owner.ID, targetID)
	if err != nil {
		t.Fatal(err)
	}
	if legacyRead.Revision != 2 || len(legacyRead.Nodes) != 4 || legacyRead.Nodes[0].AssetProjectID != source.ID || legacyRead.Nodes[1].AssetProjectID != source.ID || legacyRead.Nodes[2].AssetProjectID != "" || legacyRead.Nodes[3].AssetProjectID != "" {
		t.Fatalf("legacy source enrichment leaked ownership or missed duplicates: %+v", legacyRead)
	}
	afterRevision, afterDocument, afterUpdated := snapshot()
	if beforeRevision != afterRevision || beforeDocument != afterDocument || beforeUpdated != afterUpdated {
		t.Fatal("reading a legacy canvas persisted source metadata or changed revision")
	}
	for _, node := range []CanvasNode{{ID: "missing_asset", Type: "image", Width: 240, Height: 160, AssetProjectID: source.ID}, {ID: "bad_source", Type: "image", Width: 240, Height: 160, AssetID: assetID, AssetProjectID: "../source"}} {
		bad := CanvasDocument{Nodes: []CanvasNode{node}, Viewport: CanvasViewport{Zoom: 1}}
		if ValidateCanvasDocument(&bad) == nil {
			t.Fatal("invalid asset source project format accepted")
		}
	}
}
