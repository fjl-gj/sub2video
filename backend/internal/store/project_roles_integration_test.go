package store

import (
	"errors"
	"reflect"
	"sync"
	"testing"
)

func TestProjectRolesPersistenceAndIsolationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	owner, other := newIntegrationUser(t, env, 10), newIntegrationUser(t, env, 10)
	project, err := env.store.CreateProject(env.ctx, owner.ID, "角色测试", "", false)
	if err != nil {
		t.Fatal(err)
	}
	sourceProject, err := env.store.CreateProject(env.ctx, owner.ID, "同账号素材来源", "", false)
	if err != nil {
		t.Fatal(err)
	}
	image, err := env.store.CreateUpload(env.ctx, owner.ID, "", "character.png", "image/png", "not-read", 10)
	if err != nil {
		t.Fatal(err)
	}
	audio, err := env.store.CreateUpload(env.ctx, owner.ID, "", "voice.wav", "audio/wav", "not-read", 20)
	if err != nil {
		t.Fatal(err)
	}
	_, asset, err := env.store.AddProjectFile(env.ctx, owner.ID, sourceProject.ID, []string{"资产", "人物"}, FsItem{ID: NewAssetID(), Name: "双人设定.png", Type: "image"})
	if err != nil {
		t.Fatal(err)
	}
	type financialState struct {
		balance               float64
		tasks, orders, ledger int
	}
	financial := func() financialState {
		t.Helper()
		var value financialState
		if err := env.pool.QueryRow(env.ctx, `SELECT
(SELECT balance::float8 FROM wallets WHERE user_id=$1),
(SELECT COUNT(*) FROM generation_tasks WHERE user_id=$1),
(SELECT COUNT(*) FROM consumption_orders WHERE user_id=$1),
(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1)`, owner.ID).Scan(&value.balance, &value.tasks, &value.orders, &value.ledger); err != nil {
			t.Fatal(err)
		}
		return value
	}
	before := financial()
	roles, err := env.store.GetProjectRoles(env.ctx, owner.ID, project.ID)
	if err != nil || roles.Revision != 0 || roles.Roles == nil || len(roles.Roles) != 0 {
		t.Fatalf("initial roles: %+v %v", roles, err)
	}
	if _, err = env.store.GetProjectRoles(env.ctx, other.ID, project.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign read: %v", err)
	}
	in := []ProjectRole{
		{ID: "role_linfeng", Name: "林峰", Description: "黄黑骑手服", VoiceDescription: "沉稳青年男声", ImageSources: []SourceRefItem{{Type: "upload", ID: image.ID}, {Type: "asset", ID: asset.ID}}, AudioSource: &SourceRefItem{Type: "upload", ID: audio.ID}},
		{ID: "role_liuruyan", Name: "柳如烟", ImageSources: []SourceRefItem{{Type: "asset", ID: asset.ID}}},
		{ID: "role_guoguo", Name: "林果果"},
	}
	roles, err = env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 0, in)
	if err != nil || roles.Revision != 1 {
		t.Fatalf("save: %+v %v", roles, err)
	}
	if roles.Roles[2].ImageSources == nil {
		t.Fatal("empty image sources must serialize as []")
	}
	if !reflect.DeepEqual(roles.Roles[0], in[0]) || !reflect.DeepEqual(roles.Roles[1], in[1]) {
		t.Fatalf("save changed identities or raw descriptions: %+v", roles.Roles)
	}
	loaded, err := env.store.GetProjectRoles(env.ctx, owner.ID, project.ID)
	if err != nil || !reflect.DeepEqual(loaded.Roles, roles.Roles) || loaded.Revision != 1 {
		t.Fatalf("reload: %+v %v", loaded, err)
	}
	if _, err = env.store.SaveProjectRoles(env.ctx, other.ID, project.ID, 1, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign write: %v", err)
	}
	if _, err = env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 0, nil); !errors.Is(err, ErrProjectRolesConflict) {
		t.Fatalf("stale write: %v", err)
	}
	if _, err = env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 1, []ProjectRole{in[0], in[0]}); !errors.Is(err, ErrProjectRolesInvalid) {
		t.Fatalf("duplicate identity: %v", err)
	}
	// Both writers start from one revision. Exactly one may commit.
	errs := make(chan error, 2)
	var wg sync.WaitGroup
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 1, in)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	passed, conflicts := 0, 0
	for err := range errs {
		if err == nil {
			passed++
		} else if errors.Is(err, ErrProjectRolesConflict) {
			conflicts++
		} else {
			t.Fatal(err)
		}
	}
	if passed != 1 || conflicts != 1 {
		t.Fatalf("concurrent writes: passed=%d conflicts=%d", passed, conflicts)
	}
	// Removed material does not hide saved people, but cannot be saved again.
	if _, err := env.pool.Exec(env.ctx, `DELETE FROM uploads WHERE public_id=$1 AND user_id=$2`, image.ID, owner.ID); err != nil {
		t.Fatal(err)
	}
	loaded, err = env.store.GetProjectRoles(env.ctx, owner.ID, project.ID)
	if err != nil || loaded.Revision != 2 || len(loaded.Roles) != 3 {
		t.Fatalf("read after removal: %+v %v", loaded, err)
	}
	if _, err = env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 2, loaded.Roles); !errors.Is(err, ErrProjectRoleReference) {
		t.Fatalf("saving removed source: %v", err)
	}
	loaded, err = env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 2, []ProjectRole{})
	if err != nil || loaded.Revision != 3 || loaded.Roles == nil || len(loaded.Roles) != 0 {
		t.Fatalf("explicit clear: %+v %v", loaded, err)
	}
	if after := financial(); after != before {
		t.Fatalf("role edits changed financial state: before=%+v after=%+v", before, after)
	}
	var directorRevision, canvasCount int
	if err := env.pool.QueryRow(env.ctx, `SELECT director_revision,(SELECT COUNT(*) FROM project_canvases WHERE project_id=p.id) FROM projects p WHERE public_id=$1`, project.ID).Scan(&directorRevision, &canvasCount); err != nil {
		t.Fatal(err)
	}
	if directorRevision != 0 || canvasCount != 0 {
		t.Fatalf("role edits changed independent editor state: director=%d canvas=%d", directorRevision, canvasCount)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE projects SET trashed_at=NOW() WHERE public_id=$1`, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.GetProjectRoles(env.ctx, owner.ID, project.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("trashed read: %v", err)
	}
	if _, err = env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 3, nil); !errors.Is(err, ErrNotFound) {
		t.Fatalf("trashed write: %v", err)
	}
}

func TestProjectRolesSourceChecksIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	owner, other := newIntegrationUser(t, env, 10), newIntegrationUser(t, env, 10)
	project, err := env.store.CreateProject(env.ctx, owner.ID, "角色来源检查", "", false)
	if err != nil {
		t.Fatal(err)
	}
	foreignProject, err := env.store.CreateProject(env.ctx, other.ID, "其他账号素材", "", false)
	if err != nil {
		t.Fatal(err)
	}
	trashedProject, err := env.store.CreateProject(env.ctx, owner.ID, "已移除来源", "", false)
	if err != nil {
		t.Fatal(err)
	}
	createUpload := func(userID int64, mime string) *Upload {
		t.Helper()
		value, err := env.store.CreateUpload(env.ctx, userID, "", "reference", mime, "not-read", 10)
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	image, audio := createUpload(owner.ID, "image/png"), createUpload(owner.ID, "audio/flac")
	foreignImage, foreignAudio := createUpload(other.ID, "image/png"), createUpload(other.ID, "audio/wav")
	addAsset := func(userID int64, projectID, kind string) *FsItem {
		t.Helper()
		_, value, err := env.store.AddProjectFile(env.ctx, userID, projectID, []string{"资产", "素材"}, FsItem{ID: NewAssetID(), Name: "reference", Type: kind})
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	video := addAsset(owner.ID, project.ID, "video")
	foreignAsset := addAsset(other.ID, foreignProject.ID, "image")
	trashedAsset := addAsset(owner.ID, trashedProject.ID, "image")
	if _, err := env.pool.Exec(env.ctx, `UPDATE projects SET trashed_at=NOW() WHERE public_id=$1`, trashedProject.ID); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name   string
		images []SourceRefItem
		audio  *SourceRefItem
	}{
		{"audio in picture slot", []SourceRefItem{{Type: "upload", ID: audio.ID}}, nil},
		{"picture in voice slot", nil, &SourceRefItem{Type: "upload", ID: image.ID}},
		{"foreign picture", []SourceRefItem{{Type: "upload", ID: foreignImage.ID}}, nil},
		{"foreign voice", nil, &SourceRefItem{Type: "upload", ID: foreignAudio.ID}},
		{"video asset in picture slot", []SourceRefItem{{Type: "asset", ID: video.ID}}, nil},
		{"foreign asset", []SourceRefItem{{Type: "asset", ID: foreignAsset.ID}}, nil},
		{"trashed source project", []SourceRefItem{{Type: "asset", ID: trashedAsset.ID}}, nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 0, []ProjectRole{{ID: "role_a", Name: "角色", ImageSources: tc.images, AudioSource: tc.audio}})
			if !errors.Is(err, ErrProjectRoleReference) {
				t.Fatalf("unexpected rejection: %v", err)
			}
			stored, err := env.store.GetProjectRoles(env.ctx, owner.ID, project.ID)
			if err != nil || stored.Revision != 0 || len(stored.Roles) != 0 {
				t.Fatalf("rejection changed saved profiles: %+v %v", stored, err)
			}
		})
	}
}

func TestProjectRolesPermanentPurgeClearsProfilesWithoutDeletingSourceMediaIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	owner := newIntegrationUser(t, env, 10)
	project, err := env.store.CreateProject(env.ctx, owner.ID, "可删除角色项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	sourceProject, err := env.store.CreateProject(env.ctx, owner.ID, "保留的来源素材", "", false)
	if err != nil {
		t.Fatal(err)
	}
	_, asset, err := env.store.AddProjectFile(env.ctx, owner.ID, sourceProject.ID, []string{"资产", "人物"}, FsItem{ID: NewAssetID(), Name: "保留人物图.png", Type: "image"})
	if err != nil {
		t.Fatal(err)
	}
	audio, err := env.store.CreateUpload(env.ctx, owner.ID, "", "保留声线.wav", "audio/wav", "not-read", 20)
	if err != nil {
		t.Fatal(err)
	}
	profiles := []ProjectRole{{ID: "role_linfeng", Name: "林峰", Description: "需要随项目清除的人物资料", VoiceDescription: "需要随项目清除的声线资料", ImageSources: []SourceRefItem{{Type: "asset", ID: asset.ID}}, AudioSource: &SourceRefItem{Type: "upload", ID: audio.ID}}}
	if _, err = env.store.SaveProjectRoles(env.ctx, owner.ID, project.ID, 0, profiles); err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.TrashProject(env.ctx, owner.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.RestoreProject(env.ctx, owner.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	restored, err := env.store.GetProjectRoles(env.ctx, owner.ID, project.ID)
	if err != nil || restored.Revision != 1 || !reflect.DeepEqual(restored.Roles, profiles) {
		t.Fatalf("restoring trash lost role profiles: %+v %v", restored, err)
	}
	if _, err = env.store.TrashProject(env.ctx, owner.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		if err = env.store.PurgeProject(env.ctx, owner.ID, project.ID); err != nil {
			t.Fatal(err)
		}
		var raw string
		var revision int64
		var purged bool
		if err = env.pool.QueryRow(env.ctx, `SELECT role_bindings::text,role_bindings_revision,purged_at IS NOT NULL FROM projects WHERE public_id=$1 AND user_id=$2`, project.ID, owner.ID).Scan(&raw, &revision, &purged); err != nil {
			t.Fatal(err)
		}
		if raw != "[]" || revision != 2 || !purged {
			t.Fatalf("permanent purge retained role data or revised a replay: raw=%s revision=%d purged=%v", raw, revision, purged)
		}
	}
	if _, err = env.store.GetProjectRoles(env.ctx, owner.ID, project.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("purged roles remain accessible: %v", err)
	}
	if _, source, err := env.store.FindUserAsset(env.ctx, owner.ID, asset.ID); err != nil || source != sourceProject.ID {
		t.Fatalf("purging role profiles removed their source asset: source=%s err=%v", source, err)
	}
	if _, err = env.store.GetUpload(env.ctx, owner.ID, audio.ID); err != nil {
		t.Fatalf("purging role profiles removed their source upload: %v", err)
	}
}
