package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"
)

func trashFixtureTask(t *testing.T, env *integrationStore, userID int64, id, project, kind, status string, uncertain bool) {
	t.Helper()
	_, err := env.pool.Exec(env.ctx, `INSERT INTO generation_tasks
(public_id,user_id,title,workflow,status,progress,duration_sec,resolution,cost,project_public_id,task_kind,submit_uncertain,prompt)
VALUES($1,$2,'回收测试','文生视频',$3,100,5,'768P',1,NULLIF($4,''),$5,$6,'应被永久移除的提示词')`, id, userID, status, project, kind, uncertain)
	if err != nil {
		t.Fatal(err)
	}
}

func trashProjectIDs(items []Project) map[string]bool {
	out := map[string]bool{}
	for _, item := range items {
		out[item.ID] = true
	}
	return out
}

func assertTrashTaskHidden(t *testing.T, env *integrationStore, userID int64, id string) {
	t.Helper()
	if err := env.store.TaskAvailable(env.ctx, userID, id); !errors.Is(err, ErrNotFound) {
		t.Fatalf("task availability leaked %s: %v", id, err)
	}
	items, _, _, err := env.store.ListTasks(env.ctx, userID, "全部", 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range items {
		if item.ID == id {
			t.Fatalf("trashed task leaked in combined list: %s", id)
		}
	}
	images, _, _, err := env.store.ListImageTasks(env.ctx, userID, "全部", "", "", 1, 100)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range images {
		if item.ID == id {
			t.Fatalf("trashed image leaked in image list: %s", id)
		}
	}
}

func TestTrashLifecycleRetentionAndOwnerIsolationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	other := newIntegrationUser(t, env, 100)
	project, err := env.store.CreateProject(env.ctx, user.ID, "可恢复项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	foreign, err := env.store.CreateProject(env.ctx, other.ID, "其他用户项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	projects, err := env.store.ListProjects(env.ctx, user.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range projects {
		if item.IsDefault {
			if _, err := env.store.TrashProject(env.ctx, user.ID, item.ID); !errors.Is(err, ErrTrashConflict) {
				t.Fatalf("default project was trashable: %v", err)
			}
		}
	}
	for _, days := range []int{0, 366, -1} {
		if err := env.store.SetTrashRetention(env.ctx, user.ID, days); !errors.Is(err, ErrTrashRetention) {
			t.Fatalf("invalid retention %d accepted: %v", days, err)
		}
	}
	if err := env.store.SetTrashRetention(env.ctx, user.ID, 1); err != nil {
		t.Fatal(err)
	}
	trashFixtureTask(t, env, user.ID, "tsk_trash_video", project.ID, "video", "completed", false)
	trashFixtureTask(t, env, user.ID, "tsk_trash_image", project.ID, "image", "completed", false)
	for _, id := range []string{"tsk_trash_video", "tsk_trash_image"} {
		if err := env.store.TrashTask(env.ctx, other.ID, id); !errors.Is(err, ErrNotFound) {
			t.Fatalf("cross-owner trash accepted: %v", err)
		}
		if err := env.store.TrashTask(env.ctx, user.ID, id); err != nil {
			t.Fatal(err)
		}
		assertTrashTaskHidden(t, env, user.ID, id)
	}
	items, total, err := env.store.ListTrash(env.ctx, user.ID, "task", 1, 20)
	if err != nil || total != 2 || len(items) != 2 {
		t.Fatalf("own trash: %v, %d, %v", items, total, err)
	}
	before := map[string]time.Time{}
	for _, item := range items {
		before[item.ID] = item.ExpiresAt
		if d := item.ExpiresAt.Sub(item.TrashedAt); d < 23*time.Hour || d > 25*time.Hour {
			t.Fatalf("one-day retention not applied: %v", d)
		}
	}
	if _, total, err := env.store.ListTrash(env.ctx, other.ID, "all", 1, 20); err != nil || total != 0 {
		t.Fatalf("foreign trash leaked: %d %v", total, err)
	}
	if err := env.store.SetTrashRetention(env.ctx, user.ID, 365); err != nil {
		t.Fatal(err)
	}
	if days, err := env.store.TrashRetention(env.ctx, user.ID); err != nil || days != 365 {
		t.Fatalf("retention not persisted: %d %v", days, err)
	}
	if err := env.store.TrashTask(env.ctx, user.ID, "tsk_trash_video"); err != nil {
		t.Fatal(err)
	}
	after, _, err := env.store.ListTrash(env.ctx, user.ID, "task", 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	for _, item := range after {
		if !item.ExpiresAt.Equal(before[item.ID]) {
			t.Fatal("settings/idempotent trash reset an existing expiry")
		}
	}
	if err := env.store.RestoreTask(env.ctx, other.ID, "tsk_trash_video"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-owner restore: %v", err)
	}
	if err := env.store.PurgeTask(env.ctx, other.ID, "tsk_trash_video"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-owner permanent deletion: %v", err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, foreign.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-owner project trash: %v", err)
	}
	for _, id := range []string{"tsk_trash_video", "tsk_trash_image"} {
		if err := env.store.RestoreTask(env.ctx, user.ID, id); err != nil {
			t.Fatal(err)
		}
		if err := env.store.TaskAvailable(env.ctx, user.ID, id); err != nil {
			t.Fatalf("restored task unavailable: %v", err)
		}
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"tsk_trash_video", "tsk_trash_image"} {
		assertTrashTaskHidden(t, env, user.ID, id)
	}
	active, err := env.store.ListProjects(env.ctx, user.ID, false)
	if err != nil || trashProjectIDs(active)[project.ID] {
		t.Fatalf("trashed project in active list: %v", err)
	}
	trashed, err := env.store.ListProjects(env.ctx, user.ID, true)
	if err != nil || !trashProjectIDs(trashed)[project.ID] {
		t.Fatalf("trashed project not listed: %v", err)
	}
	if _, err := env.store.RestoreProject(env.ctx, user.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"tsk_trash_video", "tsk_trash_image"} {
		if err := env.store.TaskAvailable(env.ctx, user.ID, id); err != nil {
			t.Fatal(err)
		}
	}
}

func TestTrashRejectsActiveAndReviewTasksAndProjectsIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	for i, test := range []struct {
		status    string
		uncertain bool
	}{{"queued", false}, {"running", false}, {"running", true}, {"failed", true}} {
		project, err := env.store.CreateProject(env.ctx, user.ID, "进行中项目", "", false)
		if err != nil {
			t.Fatal(err)
		}
		id := []string{"tsk_trash_queued", "tsk_trash_running", "tsk_trash_review", "tsk_trash_uncertain"}[i]
		trashFixtureTask(t, env, user.ID, id, project.ID, "video", test.status, test.uncertain)
		if err := env.store.TrashTask(env.ctx, user.ID, id); !errors.Is(err, ErrTrashConflict) {
			t.Fatalf("active/review task accepted: %v", err)
		}
		if _, err := env.store.TrashProject(env.ctx, user.ID, project.ID); !errors.Is(err, ErrTrashConflict) {
			t.Fatalf("active/review project accepted: %v", err)
		}
		if _, total, err := env.store.ListTrash(env.ctx, user.ID, "all", 1, 100); err != nil || total != 0 {
			t.Fatalf("rejected operation changed trash: %d %v", total, err)
		}
	}
}

func trashFinancialSnapshot(t *testing.T, env *integrationStore, userID int64) string {
	t.Helper()
	var raw string
	err := env.pool.QueryRow(env.ctx, `SELECT jsonb_build_object(
'wallet',(SELECT to_jsonb(w) FROM wallets w WHERE user_id=$1),
'ledger',(SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM wallet_ledger l WHERE user_id=$1),
'orders',(SELECT jsonb_agg(to_jsonb(o) ORDER BY id) FROM consumption_orders o WHERE user_id=$1),
'identity',(SELECT to_jsonb(u)-'trash_retention_days' FROM users u WHERE id=$1),
'tasks',(SELECT jsonb_agg(jsonb_build_object('id',id,'publicId',public_id,'userId',user_id,'cost',cost,'status',status,'clientRequestId',client_request_id) ORDER BY id) FROM generation_tasks WHERE user_id=$1))::text`, userID).Scan(&raw)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestTrashPurgePreservesSavedMediaBillingAndCleanupRetryIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	project, err := env.store.CreateProject(env.ctx, user.ID, "保存素材项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	const id = "tsk_trash_purge"
	trashFixtureTask(t, env, user.ID, id, "", "video", "completed", false)
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET result_oss_url='https://storage.test/media/shared.mp4?signature=old',image_spool_path='/test-upload/private-spool',image_results='[{"url":"https://storage.test/media/private.png"}]'::jsonb WHERE public_id=$1`, id); err != nil {
		t.Fatal(err)
	}
	asset, _, err := env.store.SaveTaskToProject(env.ctx, user.ID, id, project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO consumption_orders(public_id,user_id,task_id,client_request_id,amount) SELECT 'ord_trash_purge',$1,id,'trash-finance-request',1 FROM generation_tasks WHERE public_id=$2`, user.ID, id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO wallet_ledger(public_id,user_id,type,amount,balance_after,ref_type,ref_id) VALUES('led_trash_purge',$1,'consume',-1,99,'task',$2)`, user.ID, id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE wallets SET balance=99,version=1 WHERE user_id=$1`, user.ID); err != nil {
		t.Fatal(err)
	}
	before := trashFinancialSnapshot(t, env, user.ID)
	if err := env.store.PurgeTask(env.ctx, user.ID, id); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("active-list task was purged directly: %v", err)
	}
	if err := env.store.TrashTask(env.ctx, user.ID, id); err != nil {
		t.Fatal(err)
	}
	if err := env.store.PurgeTask(env.ctx, user.ID, id); err != nil {
		t.Fatal(err)
	}
	if err := env.store.PurgeTask(env.ctx, user.ID, id); err != nil {
		t.Fatalf("permanent deletion retry not idempotent: %v", err)
	}
	if err := env.store.RestoreTask(env.ctx, user.ID, id); !errors.Is(err, ErrNotFound) {
		t.Fatalf("permanent task was restorable: %v", err)
	}
	assertTrashTaskHidden(t, env, user.ID, id)
	if before != trashFinancialSnapshot(t, env, user.ID) {
		t.Fatal("permanent deletion changed billing, wallet, order linkage or identity")
	}
	if found, err := env.store.GetProjectFile(env.ctx, user.ID, project.ID, asset.ID); err != nil || found.RemoteURL != asset.RemoteURL {
		t.Fatalf("saved asset was removed: %v", err)
	}
	jobs, err := env.store.PendingTrashCleanup(env.ctx, 20)
	if err != nil || len(jobs) != 1 {
		t.Fatalf("cleanup queue missing: %v %v", jobs, err)
	}
	job := jobs[0]
	if job.ID != id || len(job.Objects) != 2 {
		t.Fatalf("shared asset must not be queued for deletion: %+v", job)
	}
	for _, object := range job.Objects {
		if object.URL != "" && mediaIdentity(object) == mediaIdentity(PurgeObject{URL: asset.RemoteURL}) {
			t.Fatal("shared saved media entered cleanup")
		}
	}
	if err := env.store.FinishTrashCleanup(env.ctx, job, job.Objects); err != nil {
		t.Fatal(err)
	}
	reloaded, err := New(env.pool).PendingTrashCleanup(env.ctx, 20)
	if err != nil || !reflect.DeepEqual(reloaded, jobs) {
		t.Fatalf("failed cleanup was lost across store reload: %v %v", reloaded, err)
	}
	remaining := job.Objects[1:]
	if err := env.store.FinishTrashCleanup(env.ctx, job, remaining); err != nil {
		t.Fatal(err)
	}
	reloaded, err = New(env.pool).PendingTrashCleanup(env.ctx, 20)
	if err != nil || len(reloaded) != 1 || !reflect.DeepEqual(reloaded[0].Objects, remaining) {
		t.Fatalf("partial cleanup retry lost remaining objects: %v %v", reloaded, err)
	}
	if err := env.store.FinishTrashCleanup(env.ctx, job, nil); err != nil {
		t.Fatal(err)
	}
	if reloaded, err = env.store.PendingTrashCleanup(env.ctx, 20); err != nil || len(reloaded) != 0 {
		t.Fatalf("finished cleanup still queued: %v %v", reloaded, err)
	}
}

func TestTrashProjectPurgeAndExpiredItemsAreIrrecoverableIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	project, err := env.store.CreateProject(env.ctx, user.ID, "完整项目", "项目描述", false)
	if err != nil {
		t.Fatal(err)
	}
	other, err := env.store.CreateProject(env.ctx, user.ID, "应保留项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	trashFixtureTask(t, env, user.ID, "tsk_project_video", project.ID, "video", "completed", false)
	trashFixtureTask(t, env, user.ID, "tsk_project_image", project.ID, "image", "completed", false)
	trashFixtureTask(t, env, user.ID, "tsk_other_project", other.ID, "video", "completed", false)
	for _, p := range []*Project{project, other} {
		if _, err := env.store.SaveCanvas(env.ctx, user.ID, p.ID, 0, CanvasDocument{Nodes: []CanvasNode{{ID: "node_note", Type: "text", Width: 200, Height: 100, Text: "保留布局"}}, Viewport: CanvasViewport{Zoom: 1}}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.PurgeProjectContent(env.ctx, user.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.RestoreProject(env.ctx, user.ID, project.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("purged project restorable: %v", err)
	}
	for _, id := range []string{"tsk_project_video", "tsk_project_image"} {
		assertTrashTaskHidden(t, env, user.ID, id)
		if err := env.store.RestoreTask(env.ctx, user.ID, id); !errors.Is(err, ErrNotFound) {
			t.Fatalf("purged child restorable: %v", err)
		}
	}
	var count int
	if err := env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM project_canvases c JOIN projects p ON p.id=c.project_id WHERE p.public_id=$1`, project.ID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("purged canvas remains: %d %v", count, err)
	}
	if canvas, err := env.store.GetCanvas(env.ctx, user.ID, other.ID); err != nil || len(canvas.Nodes) != 1 {
		t.Fatalf("other project canvas changed: %v", err)
	}
	if err := env.store.TaskAvailable(env.ctx, user.ID, "tsk_other_project"); err != nil {
		t.Fatalf("other project task changed: %v", err)
	}
	active, err := env.store.ListProjects(env.ctx, user.ID, false)
	if err != nil || trashProjectIDs(active)[project.ID] || !trashProjectIDs(active)[other.ID] {
		t.Fatalf("wrong active projects after purge: %v", err)
	}
	trash, err := env.store.ListProjects(env.ctx, user.ID, true)
	if err != nil || trashProjectIDs(trash)[project.ID] {
		t.Fatalf("purged project stayed in trash: %v", err)
	}
	expired, err := env.store.CreateProject(env.ctx, user.ID, "过期项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, expired.ID); err != nil {
		t.Fatal(err)
	}
	trashFixtureTask(t, env, user.ID, "tsk_expired_only", "", "video", "failed", false)
	if err := env.store.TrashTask(env.ctx, user.ID, "tsk_expired_only"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE projects SET trash_expires_at=NOW()-INTERVAL '1 minute' WHERE public_id=$1`, expired.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET trash_expires_at=NOW()-INTERVAL '1 minute' WHERE public_id='tsk_expired_only'`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.RestoreProject(env.ctx, user.ID, expired.ID); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("expired project restored: %v", err)
	}
	if err := env.store.RestoreTask(env.ctx, user.ID, "tsk_expired_only"); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("expired task restored: %v", err)
	}
	if err := env.store.ExpireTrash(env.ctx, 100); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.RestoreProject(env.ctx, user.ID, expired.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired project not purged: %v", err)
	}
	if err := env.store.RestoreTask(env.ctx, user.ID, "tsk_expired_only"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired task not purged: %v", err)
	}
	var raw []byte
	if err := env.pool.QueryRow(env.ctx, `SELECT folders_json FROM projects WHERE public_id=$1`, project.ID).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	var folders map[string]FsFolder
	if err := json.Unmarshal(raw, &folders); err != nil || len(folders) != 0 {
		t.Fatalf("purged project folders remain: %v", err)
	}
}

func TestTrashRestoreUsesCreationProjectInsteadOfSavedDestinationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	origin, err := env.store.CreateProject(env.ctx, user.ID, "创作来源", "", false)
	if err != nil {
		t.Fatal(err)
	}
	destination, err := env.store.CreateProject(env.ctx, user.ID, "已存素材", "", false)
	if err != nil {
		t.Fatal(err)
	}
	const id = "tsk_trash_saved_origin"
	trashFixtureTask(t, env, user.ID, id, origin.ID, "video", "completed", false)
	input, _ := json.Marshal(map[string]string{"projectId": origin.ID})
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET input_snapshot=$2::jsonb,result_oss_url='https://storage.test/media/origin.mp4' WHERE public_id=$1`, id, string(input)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := env.store.SaveTaskToProject(env.ctx, user.ID, id, destination.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.TrashTask(env.ctx, user.ID, id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, destination.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.RestoreTask(env.ctx, user.ID, id); err != nil {
		t.Fatalf("active creation project must permit restore despite a trashed asset destination: %v", err)
	}
	if err := env.store.TaskAvailable(env.ctx, user.ID, id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.RestoreProject(env.ctx, user.ID, destination.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.TrashTask(env.ctx, user.ID, id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, origin.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.RestoreTask(env.ctx, user.ID, id); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("trashed creation project must block restore even when saved destination is active: %v", err)
	}
}

func TestTrashCleanupFailuresDoNotStarveOtherJobsIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	for _, id := range []string{"tsk_retry_first", "tsk_retry_second", "tsk_retry_third"} {
		trashFixtureTask(t, env, user.ID, id, "", "video", "completed", false)
		if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET result_oss_url='https://storage.test/media/'||public_id||'.mp4' WHERE public_id=$1`, id); err != nil {
			t.Fatal(err)
		}
		if err := env.store.TrashTask(env.ctx, user.ID, id); err != nil {
			t.Fatal(err)
		}
		if err := env.store.PurgeTask(env.ctx, user.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	first, err := env.store.PendingTrashCleanup(env.ctx, 2)
	if err != nil || len(first) != 2 {
		t.Fatalf("initial cleanup batch: %v %v", first, err)
	}
	processed := map[string]bool{}
	for _, job := range first {
		processed[job.ID] = true
		if err := env.store.FinishTrashCleanup(env.ctx, job, job.Objects); err != nil {
			t.Fatal(err)
		}
	}
	next, err := env.store.PendingTrashCleanup(env.ctx, 2)
	if err != nil || len(next) != 2 {
		t.Fatalf("retry cleanup batch: %v %v", next, err)
	}
	advanced := false
	for _, job := range next {
		if !processed[job.ID] {
			advanced = true
		}
	}
	if !advanced {
		t.Fatal("failed cleanup jobs starved another pending job")
	}
}

func TestTrashPurgingSavedAssetProjectPreservesLiveOriginTaskMediaIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	origin, err := env.store.CreateProject(env.ctx, user.ID, "创作来源", "", false)
	if err != nil {
		t.Fatal(err)
	}
	destination, err := env.store.CreateProject(env.ctx, user.ID, "保存目标", "", false)
	if err != nil {
		t.Fatal(err)
	}
	const id = "tsk_trash_live_origin"
	const media = "https://storage.test/media/keep-live-origin.mp4"
	trashFixtureTask(t, env, user.ID, id, origin.ID, "video", "completed", false)
	input, _ := json.Marshal(map[string]string{"projectId": origin.ID})
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET input_snapshot=$2::jsonb,result_oss_url=$3 WHERE public_id=$1`, id, string(input), media); err != nil {
		t.Fatal(err)
	}
	if _, _, err := env.store.SaveTaskToProject(env.ctx, user.ID, id, destination.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, destination.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.PurgeProjectContent(env.ctx, user.ID, destination.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.TaskAvailable(env.ctx, user.ID, id); err != nil {
		t.Fatalf("purging asset destination changed the origin task: %v", err)
	}
	jobs, err := env.store.PendingTrashCleanup(env.ctx, 100)
	if err != nil {
		t.Fatal(err)
	}
	for _, job := range jobs {
		for _, object := range job.Objects {
			if mediaIdentity(object) == mediaIdentity(PurgeObject{URL: media}) {
				t.Fatal("purging the saved asset project queued a live task's media for physical deletion")
			}
		}
	}
	next, err := env.store.CreateProject(env.ctx, user.ID, "新的保存目标", "", false)
	if err != nil {
		t.Fatal(err)
	}
	asset, _, err := env.store.SaveTaskToProject(env.ctx, user.ID, id, next.ID)
	if err != nil || asset == nil || asset.RemoteURL != media {
		t.Fatalf("surviving origin task cannot be saved to a new project: %v", err)
	}
	detail, err := env.store.GetClientTaskDetail(env.ctx, user.ID, id)
	if err != nil || detail.ProjectID != origin.ID || detail.SavedDestination == nil || detail.SavedDestination.ProjectID != next.ID {
		t.Fatalf("new asset destination changed the task's origin or was not persisted: detail=%+v err=%v", detail, err)
	}
}

func TestTrashProtectsCrossProjectInputsWhileTaskIsActiveOrUncertainIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	origin, err := env.store.CreateProject(env.ctx, user.ID, "进行中创作", "", false)
	if err != nil {
		t.Fatal(err)
	}
	references, err := env.store.CreateProject(env.ctx, user.ID, "参考素材项目", "", false)
	if err != nil {
		t.Fatal(err)
	}
	assetID := NewAssetID()
	folders := StandardFolders()
	assets := folders["资产"]
	materials := assets.Folders["素材"]
	materials.Items = append(materials.Items, FsItem{ID: assetID, Name: "仍在使用的参考图.png", Type: "image", MimeType: "image/png", StoragePath: "/test-upload/reference-in-use.png"})
	assets.Folders["素材"] = materials
	folders["资产"] = assets
	if err := env.store.SaveProjectFolders(env.ctx, user.ID, references.ID, folders); err != nil {
		t.Fatal(err)
	}
	const id = "tsk_trash_reference_in_use"
	trashFixtureTask(t, env, user.ID, id, origin.ID, "image", "running", false)
	meta, _ := json.Marshal(SourceMeta{Refs: []SourceRefItem{{Type: "asset", ID: assetID}}})
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET source_meta=$2::jsonb WHERE public_id=$1`, id, string(meta)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, references.ID); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("project containing an active cross-project reference was trashable: %v", err)
	}
	// Pre-existing trash can still hold inputs used by a task created before the
	// lifecycle guard was installed. Permanent deletion must check again.
	if _, err := env.pool.Exec(env.ctx, `UPDATE projects SET trashed_at=NOW(),trash_expires_at=NOW()+INTERVAL '1 day' WHERE public_id=$1`, references.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.PurgeProjectContent(env.ctx, user.ID, references.ID); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("permanent deletion removed an input used by another project's active task: %v", err)
	}
	if _, err := env.store.RestoreProject(env.ctx, user.ID, references.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET status='failed',submit_uncertain=TRUE WHERE public_id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, references.ID); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("uncertain cross-project input was not protected: %v", err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET status='completed',submit_uncertain=FALSE WHERE public_id=$1`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, references.ID); err != nil {
		t.Fatalf("resolved task should release reference protection: %v", err)
	}
	if err := env.store.PurgeProjectContent(env.ctx, user.ID, references.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.TaskAvailable(env.ctx, user.ID, id); err != nil {
		t.Fatalf("reference project deletion changed another project's completed task: %v", err)
	}
}

func TestTrashRemovedIdempotencyReplayNeverChargesAgainIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	imageUser, _, settings := imageFixture(t, env)
	videoUser := newIntegrationUser(t, env, 100)
	textMode, _, _, model := testCatalogIDs(t, env)
	for _, kind := range []string{"image", "video"} {
		for _, removed := range []string{"task-trash", "task-purge", "project-trash", "project-purge"} {
			t.Run(kind+"/"+removed, func(t *testing.T) {
				user := videoUser
				if kind == "image" {
					user = imageUser
				}
				project, err := env.store.CreateProject(env.ctx, user.ID, "幂等重放边界", "", false)
				if err != nil {
					t.Fatal(err)
				}
				key := fmt.Sprintf("removed-replay-%s-%s", kind, removed)
				var taskID, orderID string
				var replay func() (string, string, error)
				if kind == "image" {
					in := imageInput(project.ID, settings.Revision, key)
					created, err := env.store.CreateImageTask(env.ctx, user.ID, in)
					if err != nil {
						t.Fatal(err)
					}
					taskID, orderID = created.Task.ID, created.OrderID
					replay = func() (string, string, error) {
						result, err := env.store.CreateImageTask(env.ctx, user.ID, in)
						if err != nil {
							return "", "", err
						}
						return result.Task.ID, result.OrderID, nil
					}
				} else {
					in := DirectTaskInput{DirectRouteRequest: seededDirectRequest(textMode, model), ClientRequestID: key, Prompt: "幂等请求的原始镜头", ProjectID: project.ID}
					created, err := env.store.CreateTaskDirect(env.ctx, user.ID, in)
					if err != nil {
						t.Fatal(err)
					}
					taskID, orderID = created.Task.ID, created.OrderID
					replay = func() (string, string, error) {
						result, err := env.store.CreateTaskDirect(env.ctx, user.ID, in)
						if err != nil {
							return "", "", err
						}
						return result.Task.ID, result.OrderID, nil
					}
				}
				if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET status='completed',progress=100 WHERE public_id=$1`, taskID); err != nil {
					t.Fatal(err)
				}
				before := trashFinancialSnapshot(t, env, user.ID)
				switch removed {
				case "task-trash", "task-purge":
					if err := env.store.TrashTask(env.ctx, user.ID, taskID); err != nil {
						t.Fatal(err)
					}
					if removed == "task-purge" {
						if err := env.store.PurgeTask(env.ctx, user.ID, taskID); err != nil {
							t.Fatal(err)
						}
					}
				case "project-trash", "project-purge":
					if _, err := env.store.TrashProject(env.ctx, user.ID, project.ID); err != nil {
						t.Fatal(err)
					}
					if removed == "project-purge" {
						if err := env.store.PurgeProjectContent(env.ctx, user.ID, project.ID); err != nil {
							t.Fatal(err)
						}
					}
				}
				for attempt := 0; attempt < 2; attempt++ {
					if _, _, err := replay(); !errors.Is(err, ErrTaskRemoved) {
						t.Fatalf("old key for %s %s must return the explicit removed-task outcome, got %v", kind, removed, err)
					}
					if before != trashFinancialSnapshot(t, env, user.ID) {
						t.Fatal("removed-task replay changed the original order, balance, ledger, task identity or account")
					}
				}
				if removed == "task-trash" || removed == "project-trash" {
					if removed == "task-trash" {
						err = env.store.RestoreTask(env.ctx, user.ID, taskID)
					} else {
						_, err = env.store.RestoreProject(env.ctx, user.ID, project.ID)
					}
					if err != nil {
						t.Fatal(err)
					}
					gotTask, gotOrder, err := replay()
					if err != nil || gotTask != taskID || gotOrder != orderID {
						t.Fatalf("restored task did not replay its original order: task=%q order=%q err=%v", gotTask, gotOrder, err)
					}
					if before != trashFinancialSnapshot(t, env, user.ID) {
						t.Fatal("restored-task replay charged again")
					}
				}
			})
		}
	}
	// A new request with no matching order must retain the ordinary not-found
	// outcome. Only an established idempotency hit can terminate client pending.
	before := trashFinancialSnapshot(t, env, videoUser.ID)
	_, err := env.store.CreateTaskDirect(env.ctx, videoUser.ID, DirectTaskInput{DirectRouteRequest: seededDirectRequest(textMode, model), ClientRequestID: "fresh-key-missing-project", Prompt: "缺少目标项目", ProjectID: "prj_missing_trash"})
	if !errors.Is(err, ErrNotFound) || errors.Is(err, ErrTaskRemoved) {
		t.Fatalf("fresh missing-project request must remain ordinary not-found: %v", err)
	}
	if before != trashFinancialSnapshot(t, env, videoUser.ID) {
		t.Fatal("missing-project request changed accounting")
	}
}

func TestTrashSourceProjectBlocksDirectSaveUntilRestoreIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	user := newIntegrationUser(t, env, 100)
	origin, err := env.store.CreateProject(env.ctx, user.ID, "已移入回收站的来源", "", false)
	if err != nil {
		t.Fatal(err)
	}
	destination, err := env.store.CreateProject(env.ctx, user.ID, "活跃保存目标", "", false)
	if err != nil {
		t.Fatal(err)
	}
	const id = "tsk_trash_source_save"
	const media = "https://storage.test/media/source-restore-save.mp4"
	trashFixtureTask(t, env, user.ID, id, origin.ID, "video", "completed", false)
	input, _ := json.Marshal(map[string]string{"projectId": origin.ID})
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET input_snapshot=$2::jsonb,result_oss_url=$3 WHERE public_id=$1`, id, string(input), media); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, user.ID, origin.ID); err != nil {
		t.Fatal(err)
	}
	before := trashFinancialSnapshot(t, env, user.ID)
	if _, _, err := env.store.SaveTaskToProject(env.ctx, user.ID, id, destination.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("direct save bypassed the trashed origin project: %v", err)
	}
	unchanged, err := env.store.GetProject(env.ctx, user.ID, destination.ID)
	if err != nil || unchanged.FileCount != 0 {
		t.Fatalf("rejected save changed destination contents: %v", err)
	}
	if _, err := env.store.RestoreProject(env.ctx, user.ID, origin.ID); err != nil {
		t.Fatal(err)
	}
	asset, _, err := env.store.SaveTaskToProject(env.ctx, user.ID, id, destination.ID)
	if err != nil || asset == nil || asset.RemoteURL != media {
		t.Fatalf("restored origin task could not be saved: %v", err)
	}
	if before != trashFinancialSnapshot(t, env, user.ID) {
		t.Fatal("project restore and save changed billing or account identity")
	}
}
