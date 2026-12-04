package worker

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func TestImageSpoolCleanupCrashRetryAndSafetyIntegration(t *testing.T) {
	ctx, st := openWorkerIntegrationStore(t)
	u, err := st.CreateUserWithWallet(ctx, "spool-cleanup@example.test", "unused", "Spool", "Spool", 10)
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{UploadDir: t.TempDir()}
	spoolDir := filepath.Join(cfg.UploadDir, "image-results")
	if err := os.MkdirAll(spoolDir, 0o700); err != nil {
		t.Fatal(err)
	}
	newTask := func(label, status, path string, uncertain bool) *store.ImageTask {
		t.Helper()
		task := &store.ImageTask{ID: "tsk_spool_" + label, UserID: u.ID, ClaimToken: "claim-" + label, SpoolPath: path}
		if err := st.Pool.QueryRow(ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,duration_sec,resolution,cost,task_kind,execution_mode,image_spool_path,submit_uncertain,claim_token)
VALUES($1,$2,'spool cleanup','图片创作',$3,0,'1024x1024',0,'image','image_api',$4,$5,$6) RETURNING id`, task.ID, u.ID, status, path, uncertain, task.ClaimToken).Scan(&task.InternalID); err != nil {
			t.Fatal(err)
		}
		return task
	}
	assertPath := func(task *store.ImageTask, expected string) {
		t.Helper()
		var path string
		if err := st.Pool.QueryRow(ctx, `SELECT image_spool_path FROM generation_tasks WHERE id=$1`, task.InternalID).Scan(&path); err != nil || path != expected {
			t.Fatalf("task %s retained path=%q want=%q err=%v", task.ID, path, expected, err)
		}
	}
	complete := func(task *store.ImageTask) {
		t.Helper()
		if err := st.CompleteImageTask(ctx, task, []store.ImageResult{{ID: task.ID + "_1", URL: "https://storage.test/" + task.ID + ".png"}}, nil, "already-generated"); err != nil {
			t.Fatal(err)
		}
	}
	t.Run("commit before crash leaves cleanup recoverable", func(t *testing.T) {
		path := filepath.Join(spoolDir, "tsk_spool_crash.png")
		if err := os.WriteFile(path, []byte("delivered local bytes"), 0o600); err != nil {
			t.Fatal(err)
		}
		task := newTask("crash", "running", path, false)
		complete(task) // Simulate a crash before the worker's filesystem delete.
		assertPath(task, path)
		if err := cleanupImageSpools(ctx, st, cfg); err != nil {
			t.Fatal(err)
		}
		assertPath(task, "")
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("crash spool retained: %v", err)
		}
	})
	t.Run("failed removal retains pointer and later retries", func(t *testing.T) {
		path := filepath.Join(spoolDir, "tsk_spool_retry.png")
		if err := os.Mkdir(path, 0o700); err != nil {
			t.Fatal(err)
		}
		task := newTask("retry", "running", path, false)
		complete(task)
		if err := cleanupImageSpools(ctx, st, cfg); err == nil {
			t.Fatal("non-file removal did not fail")
		}
		assertPath(task, path)
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("filesystem repaired"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := cleanupImageSpools(ctx, st, cfg); err != nil {
			t.Fatal(err)
		}
		assertPath(task, "")
	})
	t.Run("concurrent or repeated deletion is idempotent", func(t *testing.T) {
		path := filepath.Join(spoolDir, "tsk_spool_missing.png")
		task := newTask("missing", "failed", path, false)
		item := store.ImageSpoolCleanup{TaskID: task.InternalID, PublicID: task.ID, Path: path}
		for range 2 {
			if err := cleanupImageSpool(ctx, st, cfg, item); err != nil {
				t.Fatal(err)
			}
		}
		assertPath(task, "")
	})
	t.Run("review files remain and stale path cannot clear a replacement", func(t *testing.T) {
		path := filepath.Join(spoolDir, "tsk_spool_review.png")
		if err := os.WriteFile(path, []byte("needed for delivery"), 0o600); err != nil {
			t.Fatal(err)
		}
		task := newTask("review", "running", path, true)
		if err := cleanupImageSpools(ctx, st, cfg); err != nil {
			t.Fatal(err)
		}
		assertPath(task, path)
		if _, err := os.Stat(path); err != nil {
			t.Fatal("review file removed", err)
		}
		if err := st.FinishImageSpoolCleanup(ctx, store.ImageSpoolCleanup{TaskID: task.InternalID, PublicID: task.ID, Path: path}, true); err != nil {
			t.Fatal(err)
		}
		assertPath(task, path)
		terminal := newTask("replacement", "completed", "new-registered-path", false)
		if err := st.FinishImageSpoolCleanup(ctx, store.ImageSpoolCleanup{TaskID: terminal.InternalID, Path: "old-path"}, true); err != nil {
			t.Fatal(err)
		}
		assertPath(terminal, "new-registered-path")
	})
	t.Run("outside and symlink targets remain untouched", func(t *testing.T) {
		outside := filepath.Join(t.TempDir(), "keep.png")
		if err := os.WriteFile(outside, []byte("keep"), 0o600); err != nil {
			t.Fatal(err)
		}
		task := newTask("outside", "failed", outside, false)
		if err := cleanupImageSpool(ctx, st, cfg, store.ImageSpoolCleanup{TaskID: task.InternalID, PublicID: task.ID, Path: outside}); err == nil {
			t.Fatal("foreign path was accepted")
		}
		assertPath(task, outside)
		link := filepath.Join(spoolDir, "tsk_spool_link.png")
		if err := os.Symlink(outside, link); err == nil {
			linked := newTask("link", "failed", link, false)
			if err := cleanupImageSpool(ctx, st, cfg, store.ImageSpoolCleanup{TaskID: linked.InternalID, PublicID: linked.ID, Path: link}); err == nil {
				t.Fatal("escaping symlink was accepted")
			}
			assertPath(linked, link)
		} else {
			t.Logf("symlink creation unavailable: %v", err)
		}
		if _, err := os.Stat(outside); err != nil {
			t.Fatal("foreign image removed", err)
		}
	})
	if balance, err := st.GetBalance(ctx, u.ID); err != nil || balance != 10 {
		t.Fatalf("cleanup changed billing: %v %v", balance, err)
	}
}
