package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"time"

	"github.com/jackc/pgx/v5"
)

var ErrTrashConflict = errors.New("内容状态不允许此操作")
var ErrTrashRetention = errors.New("保留时间需为 1 至 365 天")

// ErrTaskRemoved is returned only after an existing owned order proves that the
// original idempotency key was already accepted. It must never trigger a retry
// with a fresh key or disclose the removed creative payload.
var ErrTaskRemoved = errors.New("原任务已删除，原请求已核对；财务记录保留，可重新创作")

type TrashEntry struct {
	ID        string    `json:"id"`
	Kind      string    `json:"kind"`
	Name      string    `json:"name"`
	TaskKind  string    `json:"taskKind,omitempty"`
	ProjectID string    `json:"projectId,omitempty"`
	TrashedAt time.Time `json:"trashedAt"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type PurgeObject struct {
	Path string `json:"path,omitempty"`
	URL  string `json:"url,omitempty"`
}

type TrashCleanup struct {
	Kind    string
	ID      string
	Objects []PurgeObject
}

func (s *Store) TrashRetention(ctx context.Context, userID int64) (int, error) {
	var days int
	err := s.Pool.QueryRow(ctx, `SELECT trash_retention_days FROM users WHERE id=$1 AND deleted_at IS NULL`, userID).Scan(&days)
	return days, err
}

func (s *Store) SetTrashRetention(ctx context.Context, userID int64, days int) error {
	if days < 1 || days > 365 {
		return ErrTrashRetention
	}
	tag, err := s.Pool.Exec(ctx, `UPDATE users SET trash_retention_days=$2 WHERE id=$1 AND deleted_at IS NULL`, userID, days)
	if err == nil && tag.RowsAffected() != 1 {
		return ErrNotFound
	}
	return err
}

func (s *Store) trashProjectLifecycle(ctx context.Context, userID int64, id string, restore bool) (*Project, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err = lockTrash(ctx, tx, userID); err != nil {
		return nil, err
	}
	p, err := s.scanProject(tx.QueryRow(ctx, `SELECT public_id,user_id,name,description,is_default,trashed_at,folders_json,created_at,updated_at FROM projects WHERE user_id=$1 AND public_id=$2 AND purged_at IS NULL FOR UPDATE`, userID, id))
	if err != nil {
		return nil, err
	}
	if restore {
		if !p.Trashed {
			return nil, fmt.Errorf("%w：项目不在回收站", ErrTrashConflict)
		}
		var expires *time.Time
		if err = tx.QueryRow(ctx, `SELECT trash_expires_at FROM projects WHERE user_id=$1 AND public_id=$2`, userID, id).Scan(&expires); err != nil {
			return nil, err
		}
		if expires != nil && !expires.After(time.Now()) {
			return nil, fmt.Errorf("%w：保留期限已结束", ErrTrashConflict)
		}
		_, err = tx.Exec(ctx, `UPDATE projects SET trashed_at=NULL,trash_expires_at=NULL,updated_at=NOW() WHERE user_id=$1 AND public_id=$2`, userID, id)
		p.Trashed = false
		p.TrashedAt = nil
	} else {
		if p.IsDefault {
			return nil, fmt.Errorf("%w：默认项目不能移入回收站", ErrTrashConflict)
		}
		if p.Trashed {
			return nil, fmt.Errorf("%w：项目已在回收站", ErrTrashConflict)
		}
		if err = protectProjectInputs(ctx, tx, userID, p.Folders); err != nil {
			return nil, err
		}
		var active bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM generation_tasks WHERE user_id=$1 AND `+taskProjectSQL("")+`=$2 AND purged_at IS NULL AND (status IN ('queued','running') OR submit_uncertain))`, userID, id).Scan(&active); err != nil {
			return nil, err
		}
		if active {
			return nil, fmt.Errorf("%w：项目仍有进行中或待核对任务", ErrTrashConflict)
		}
		var when time.Time
		err = tx.QueryRow(ctx, `UPDATE projects SET trashed_at=NOW(),trash_expires_at=NOW()+(SELECT trash_retention_days FROM users WHERE id=$1)*INTERVAL '1 day',updated_at=NOW() WHERE user_id=$1 AND public_id=$2 RETURNING trashed_at`, userID, id).Scan(&when)
		p.Trashed = true
		p.TrashedAt = &when
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE user_drafts SET current_project_public_id=(SELECT public_id FROM projects WHERE user_id=$1 AND is_default AND trashed_at IS NULL AND purged_at IS NULL LIMIT 1) WHERE user_id=$1 AND current_project_public_id=$2`, userID, id)
		}
	}
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return p, nil
}

func (s *Store) ListTrash(ctx context.Context, userID int64, kind string, page, size int) ([]TrashEntry, int, error) {
	if kind != "" && kind != "all" && kind != "project" && kind != "task" {
		return nil, 0, errors.New("回收站类型不正确")
	}
	if page < 1 {
		page = 1
	}
	if size < 1 {
		size = 20
	}
	if size > 100 {
		size = 100
	}
	entries := `SELECT public_id AS id,'project' AS kind,name,'' AS task_kind,public_id AS project_id,trashed_at,trash_expires_at FROM projects WHERE user_id=$1 AND trashed_at IS NOT NULL AND purged_at IS NULL
UNION ALL
SELECT t.public_id,'task',t.title,t.task_kind,` + taskProjectSQL("t.") + `,t.trashed_at,t.trash_expires_at FROM generation_tasks t WHERE t.user_id=$1 AND t.trashed_at IS NOT NULL AND t.purged_at IS NULL AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.public_id=` + taskProjectSQL("t.") + ` AND p.user_id=t.user_id AND (p.trashed_at IS NOT NULL OR p.purged_at IS NOT NULL))`
	filter := ` FROM (` + entries + `) entry WHERE ($2 IN ('','all') OR kind=$2)`
	var total int
	if err := s.Pool.QueryRow(ctx, `SELECT COUNT(*)`+filter, userID, kind).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.Pool.Query(ctx, `SELECT id,kind,name,task_kind,project_id,trashed_at,trash_expires_at`+filter+` ORDER BY trashed_at DESC,id LIMIT $3 OFFSET $4`, userID, kind, size, (page-1)*size)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := []TrashEntry{}
	for rows.Next() {
		var item TrashEntry
		if err = rows.Scan(&item.ID, &item.Kind, &item.Name, &item.TaskKind, &item.ProjectID, &item.TrashedAt, &item.ExpiresAt); err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}

// User-scoped serialization keeps restore/expiry/permanent deletion mutually exclusive.
func lockTrash(ctx context.Context, tx pgx.Tx, userID int64) error {
	_, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, fmt.Sprintf("sub2video:trash:%d", userID))
	return err
}

func (s *Store) TaskAvailable(ctx context.Context, userID int64, id string) error {
	var available bool
	err := s.routeDB().QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM generation_tasks t WHERE t.public_id=$1 AND t.user_id=$2 AND t.trashed_at IS NULL AND t.purged_at IS NULL AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.public_id=`+taskProjectSQL("t.")+` AND p.user_id=t.user_id AND (p.trashed_at IS NOT NULL OR p.purged_at IS NOT NULL)))`, id, userID).Scan(&available)
	if err != nil {
		return err
	}
	if !available {
		return ErrNotFound
	}
	return nil
}

func (s *Store) TrashTask(ctx context.Context, userID int64, id string) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err = lockTrash(ctx, tx, userID); err != nil {
		return err
	}
	var status string
	var uncertain bool
	var trashed, purged *time.Time
	err = tx.QueryRow(ctx, `SELECT status,submit_uncertain,trashed_at,purged_at FROM generation_tasks WHERE user_id=$1 AND public_id=$2 FOR UPDATE`, userID, id).Scan(&status, &uncertain, &trashed, &purged)
	if errors.Is(err, pgx.ErrNoRows) || purged != nil {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if uncertain || (status != "completed" && status != "failed" && status != "cancelled") {
		return fmt.Errorf("%w：请先完成或取消任务，待核对任务暂不可删除", ErrTrashConflict)
	}
	if trashed == nil {
		_, err = tx.Exec(ctx, `UPDATE generation_tasks SET trashed_at=NOW(),trash_expires_at=NOW()+(SELECT trash_retention_days FROM users WHERE id=$1)*INTERVAL '1 day' WHERE user_id=$1 AND public_id=$2`, userID, id)
	}
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) RestoreTask(ctx context.Context, userID int64, id string) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err = lockTrash(ctx, tx, userID); err != nil {
		return err
	}
	var parent string
	var trashed, purged, expires *time.Time
	err = tx.QueryRow(ctx, `SELECT `+taskProjectSQL("")+`,trashed_at,purged_at,trash_expires_at FROM generation_tasks WHERE user_id=$1 AND public_id=$2 FOR UPDATE`, userID, id).Scan(&parent, &trashed, &purged, &expires)
	if errors.Is(err, pgx.ErrNoRows) || purged != nil {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if trashed == nil {
		return fmt.Errorf("%w：任务不在回收站", ErrTrashConflict)
	}
	if expires != nil && !expires.After(time.Now()) {
		return fmt.Errorf("%w：保留期限已结束", ErrTrashConflict)
	}
	if parent != "" {
		var unavailable bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM projects WHERE user_id=$1 AND public_id=$2 AND (trashed_at IS NOT NULL OR purged_at IS NOT NULL))`, userID, parent).Scan(&unavailable); err != nil {
			return err
		}
		if unavailable {
			return fmt.Errorf("%w：请先恢复所属项目", ErrTrashConflict)
		}
	}
	_, err = tx.Exec(ctx, `UPDATE generation_tasks SET trashed_at=NULL,trash_expires_at=NULL WHERE user_id=$1 AND public_id=$2`, userID, id)
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func mediaIdentity(object PurgeObject) string {
	if object.Path != "" {
		return "path:" + object.Path
	}
	u, err := url.Parse(object.URL)
	if err != nil {
		return "url:" + object.URL
	}
	u.RawQuery = ""
	u.Fragment = ""
	return "url:" + u.String()
}

func folderObjects(folders map[string]FsFolder) []PurgeObject {
	out := []PurgeObject{}
	for _, folder := range folders {
		for _, item := range folder.Items {
			if item.StoragePath != "" {
				out = append(out, PurgeObject{Path: item.StoragePath})
			}
			if item.RemoteURL != "" {
				out = append(out, PurgeObject{URL: item.RemoteURL})
			}
		}
		out = append(out, folderObjects(folder.Folders)...)
	}
	return out
}

func protectProjectInputs(ctx context.Context, tx pgx.Tx, userID int64, folders map[string]FsFolder) error {
	ids := []string{}
	var collect func(map[string]FsFolder)
	collect = func(level map[string]FsFolder) {
		for _, folder := range level {
			for _, item := range folder.Items {
				ids = append(ids, item.ID)
			}
			collect(folder.Folders)
		}
	}
	collect(folders)
	if len(ids) == 0 {
		return nil
	}
	var referenced bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM generation_tasks WHERE user_id=$1 AND purged_at IS NULL AND (status IN ('queued','running') OR submit_uncertain) AND jsonb_path_query_array(source_meta,'$.**.id') ?| $2::text[])`, userID, ids).Scan(&referenced)
	if err != nil {
		return err
	}
	if referenced {
		return fmt.Errorf("%w：项目素材仍被进行中或待核对任务引用", ErrTrashConflict)
	}
	return nil
}

func unsharedObjects(ctx context.Context, tx pgx.Tx, userID int64, excludingProject, excludingTask string, objects []PurgeObject) ([]PurgeObject, error) {
	rows, err := tx.Query(ctx, `SELECT folders_json FROM projects WHERE user_id=$1 AND public_id<>$2 AND purged_at IS NULL`, userID, excludingProject)
	if err != nil {
		return nil, err
	}
	used := map[string]bool{}
	for rows.Next() {
		var raw []byte
		if err = rows.Scan(&raw); err != nil {
			rows.Close()
			return nil, err
		}
		var folders map[string]FsFolder
		if err = json.Unmarshal(raw, &folders); err != nil {
			rows.Close()
			return nil, err
		}
		for _, object := range folderObjects(folders) {
			used[mediaIdentity(object)] = true
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	rows, err = tx.Query(ctx, `SELECT COALESCE(result_oss_url,''),image_results,image_spool_path FROM generation_tasks WHERE user_id=$1 AND public_id<>$2 AND purged_at IS NULL`, userID, excludingTask)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var result, spool string
		var raw []byte
		if err = rows.Scan(&result, &raw, &spool); err != nil {
			rows.Close()
			return nil, err
		}
		if result != "" {
			used[mediaIdentity(PurgeObject{URL: result})] = true
		}
		if spool != "" {
			used[mediaIdentity(PurgeObject{Path: spool})] = true
		}
		var images []ImageResult
		if err = json.Unmarshal(raw, &images); err != nil {
			rows.Close()
			return nil, err
		}
		for _, image := range images {
			if image.URL != "" {
				used[mediaIdentity(PurgeObject{URL: image.URL})] = true
			}
		}
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return nil, err
	}
	result := []PurgeObject{}
	for _, object := range objects {
		key := mediaIdentity(object)
		if !used[key] {
			result = append(result, object)
			used[key] = true
		}
	}
	return result, nil
}

func taskObjects(ctx context.Context, tx pgx.Tx, userID int64, id string) ([]PurgeObject, error) {
	var raw []byte
	var result, spool string
	err := tx.QueryRow(ctx, `SELECT image_results,COALESCE(result_oss_url,''),image_spool_path FROM generation_tasks WHERE user_id=$1 AND public_id=$2`, userID, id).Scan(&raw, &result, &spool)
	if err != nil {
		return nil, err
	}
	var images []ImageResult
	if err = json.Unmarshal(raw, &images); err != nil {
		return nil, err
	}
	objects := []PurgeObject{}
	if result != "" {
		objects = append(objects, PurgeObject{URL: result})
	}
	if spool != "" {
		objects = append(objects, PurgeObject{Path: spool})
	}
	for _, image := range images {
		if image.URL != "" {
			objects = append(objects, PurgeObject{URL: image.URL})
		}
	}
	return objects, nil
}

func tombstoneTask(ctx context.Context, tx pgx.Tx, userID int64, id string, objects []PurgeObject) error {
	raw, _ := json.Marshal(objects)
	// Keep the billing identity and order linkage, but permanently remove creator content.
	_, err := tx.Exec(ctx, `UPDATE generation_tasks SET purged_at=NOW(),title='已删除任务',prompt='',source_ref='',source_meta='{}'::jsonb,input_snapshot='{}'::jsonb,image_params='{}'::jsonb,image_results='[]'::jsonb,image_spool_path='',result_url='',result_oss_url='',thumb_url='',fail_reason='',purge_objects=$3::jsonb WHERE user_id=$1 AND public_id=$2`, userID, id, string(raw))
	return err
}

func (s *Store) PurgeTask(ctx context.Context, userID int64, id string) error {
	return s.purgeTask(ctx, userID, id, false)
}
func (s *Store) purgeTask(ctx context.Context, userID int64, id string, expiredOnly bool) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err = lockTrash(ctx, tx, userID); err != nil {
		return err
	}
	var trashed, purged, expires *time.Time
	err = tx.QueryRow(ctx, `SELECT trashed_at,purged_at,trash_expires_at FROM generation_tasks WHERE user_id=$1 AND public_id=$2 FOR UPDATE`, userID, id).Scan(&trashed, &purged, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if purged != nil {
		return tx.Commit(ctx)
	}
	if trashed == nil {
		return fmt.Errorf("%w：只能从回收站永久删除", ErrTrashConflict)
	}
	if expiredOnly && (expires == nil || expires.After(time.Now())) {
		return tx.Commit(ctx)
	}
	objects, err := taskObjects(ctx, tx, userID, id)
	if err != nil {
		return err
	}
	objects, err = unsharedObjects(ctx, tx, userID, "", id, objects)
	if err != nil {
		return err
	}
	if err = tombstoneTask(ctx, tx, userID, id, objects); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) PurgeProjectContent(ctx context.Context, userID int64, id string) error {
	return s.purgeProjectContent(ctx, userID, id, false)
}
func (s *Store) purgeProjectContent(ctx context.Context, userID int64, id string, expiredOnly bool) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err = lockTrash(ctx, tx, userID); err != nil {
		return err
	}
	var internal int64
	var isDefault bool
	var raw []byte
	var trashed, purged, expires *time.Time
	err = tx.QueryRow(ctx, `SELECT id,is_default,folders_json,trashed_at,purged_at,trash_expires_at FROM projects WHERE user_id=$1 AND public_id=$2 FOR UPDATE`, userID, id).Scan(&internal, &isDefault, &raw, &trashed, &purged, &expires)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if purged != nil {
		return tx.Commit(ctx)
	}
	if isDefault || trashed == nil {
		return fmt.Errorf("%w：只能永久删除回收站中的非默认项目", ErrTrashConflict)
	}
	if expiredOnly && (expires == nil || expires.After(time.Now())) {
		return tx.Commit(ctx)
	}
	var folders map[string]FsFolder
	if err = json.Unmarshal(raw, &folders); err != nil {
		return err
	}
	if err = protectProjectInputs(ctx, tx, userID, folders); err != nil {
		return err
	}
	objects := folderObjects(folders)
	rows, err := tx.Query(ctx, `SELECT public_id,status,submit_uncertain FROM generation_tasks WHERE user_id=$1 AND `+taskProjectSQL("")+`=$2 AND purged_at IS NULL FOR UPDATE`, userID, id)
	if err != nil {
		return err
	}
	ids := []string{}
	for rows.Next() {
		var task, status string
		var uncertain bool
		if err = rows.Scan(&task, &status, &uncertain); err != nil {
			rows.Close()
			return err
		}
		if uncertain || status == "queued" || status == "running" {
			rows.Close()
			return fmt.Errorf("%w：项目仍有进行中或待核对任务", ErrTrashConflict)
		}
		ids = append(ids, task)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, task := range ids {
		media, e := taskObjects(ctx, tx, userID, task)
		if e != nil {
			return e
		}
		objects = append(objects, media...)
		if err = tombstoneTask(ctx, tx, userID, task, []PurgeObject{}); err != nil {
			return err
		}
	}
	objects, err = unsharedObjects(ctx, tx, userID, id, "", objects)
	if err != nil {
		return err
	}
	pending, _ := json.Marshal(objects)
	if _, err = tx.Exec(ctx, `UPDATE generation_tasks SET saved_to_project=FALSE,project_public_id=NULL WHERE user_id=$1 AND project_public_id=$2 AND purged_at IS NULL`, userID, id); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `DELETE FROM project_canvases WHERE project_id=$1`, internal); err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE projects SET purged_at=NOW(),name='已删除项目',description='',folders_json='{}'::jsonb,director_board='[]'::jsonb,role_bindings='[]'::jsonb,role_bindings_revision=role_bindings_revision+1,purge_objects=$3::jsonb WHERE user_id=$1 AND public_id=$2`, userID, id, string(pending))
	if err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *Store) ExpireTrash(ctx context.Context, limit int) error {
	if limit < 1 || limit > 100 {
		limit = 20
	}
	rows, err := s.Pool.Query(ctx, `SELECT user_id,public_id,kind FROM (SELECT user_id,public_id,'project' AS kind,updated_at FROM projects WHERE purged_at IS NULL AND trashed_at IS NOT NULL AND trash_expires_at<=NOW() UNION ALL SELECT user_id,public_id,'task',updated_at FROM generation_tasks WHERE purged_at IS NULL AND trashed_at IS NOT NULL AND trash_expires_at<=NOW()) expired ORDER BY updated_at,public_id LIMIT $1`, limit)
	if err != nil {
		return err
	}
	type expired struct {
		user     int64
		id, kind string
	}
	list := []expired{}
	for rows.Next() {
		var item expired
		if err = rows.Scan(&item.user, &item.id, &item.kind); err != nil {
			rows.Close()
			return err
		}
		list = append(list, item)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	for _, item := range list {
		if item.kind == "project" {
			err = s.purgeProjectContent(ctx, item.user, item.id, true)
		} else {
			err = s.purgeTask(ctx, item.user, item.id, true)
		}
		if err != nil && !errors.Is(err, ErrNotFound) && !errors.Is(err, ErrTrashConflict) {
			return err
		}
		if errors.Is(err, ErrTrashConflict) {
			table := "generation_tasks"
			if item.kind == "project" {
				table = "projects"
			}
			if _, e := s.Pool.Exec(ctx, `UPDATE `+table+` SET updated_at=NOW() WHERE user_id=$1 AND public_id=$2 AND purged_at IS NULL`, item.user, item.id); e != nil {
				return e
			}
		}
	}
	return nil
}

func (s *Store) PendingTrashCleanup(ctx context.Context, limit int) ([]TrashCleanup, error) {
	if limit < 1 || limit > 100 {
		limit = 20
	}
	rows, err := s.Pool.Query(ctx, `SELECT public_id,kind,purge_objects FROM(SELECT public_id,'project' AS kind,purge_objects,updated_at FROM projects WHERE purged_at IS NOT NULL AND purge_objects<>'[]'::jsonb UNION ALL SELECT public_id,'task',purge_objects,updated_at FROM generation_tasks WHERE purged_at IS NOT NULL AND purge_objects<>'[]'::jsonb) pending ORDER BY updated_at,public_id LIMIT $1`, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []TrashCleanup{}
	for rows.Next() {
		var item TrashCleanup
		var raw []byte
		if err = rows.Scan(&item.ID, &item.Kind, &raw); err != nil {
			return nil, err
		}
		if err = json.Unmarshal(raw, &item.Objects); err != nil {
			return nil, err
		}
		list = append(list, item)
	}
	return list, rows.Err()
}

func (s *Store) FinishTrashCleanup(ctx context.Context, item TrashCleanup, remaining []PurgeObject) error {
	table := "generation_tasks"
	if item.Kind == "project" {
		table = "projects"
	}
	if remaining == nil {
		remaining = []PurgeObject{}
	}
	raw, _ := json.Marshal(remaining)
	_, err := s.Pool.Exec(ctx, `UPDATE `+table+` SET purge_objects=$2::jsonb,updated_at=NOW() WHERE public_id=$1 AND purged_at IS NOT NULL`, item.ID, string(raw))
	return err
}
