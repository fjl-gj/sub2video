package worker

import (
	"context"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func StartTrash(ctx context.Context, st *store.Store, cfg config.Config, interval time.Duration) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		if interval < time.Second {
			interval = time.Minute
		}
		tick := time.NewTicker(interval)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if err := SweepTrash(ctx, st, cfg); err != nil {
					log.Print("trash cleanup deferred; retained for retry")
				}
			}
		}
	}()
	return done
}

// Confine local removal to the configured upload tree, including symlink resolution.
func removeTrashFile(root, path string) error {
	base, err := filepath.Abs(root)
	if err != nil || root == "" {
		return errors.New("invalid upload root")
	}
	target, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	within := func(base, target string) bool {
		rel, e := filepath.Rel(base, target)
		return e == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(os.PathSeparator)) && !filepath.IsAbs(rel)
	}
	if !within(base, target) {
		return errors.New("cleanup outside upload tree")
	}
	resolved, err := filepath.EvalSymlinks(target)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	resolvedRoot, err := filepath.EvalSymlinks(base)
	if err != nil {
		return err
	}
	if !within(resolvedRoot, resolved) {
		return errors.New("cleanup outside resolved upload tree")
	}
	if info, err := os.Stat(target); err != nil {
		return err
	} else if !info.Mode().IsRegular() {
		return errors.New("cleanup target is not a file")
	}
	return os.Remove(target)
}

func SweepTrash(ctx context.Context, st *store.Store, cfg config.Config) error {
	if err := st.ExpireTrash(ctx, 20); err != nil {
		return err
	}
	jobs, err := st.PendingTrashCleanup(ctx, 20)
	if err != nil {
		return err
	}
	objects := st.LoadObjectStore(ctx, cfg)
	for _, job := range jobs {
		remaining := []store.PurgeObject{}
		for _, object := range job.Objects {
			itemCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			if object.Path != "" {
				err = removeTrashFile(cfg.UploadDir, object.Path)
			} else if object.URL != "" {
				err = objects.DeleteURL(itemCtx, object.URL)
			} else {
				err = nil
			}
			cancel()
			if err != nil {
				remaining = append(remaining, object)
			}
		}
		if err = st.FinishTrashCleanup(ctx, job, remaining); err != nil {
			return err
		}
	}
	return nil
}
