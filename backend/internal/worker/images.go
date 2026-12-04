package worker

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/provider/imageapi"
	"github.com/sbu2video/backend/internal/store"
)

// The image supplier has its own serialized dispatch lane. The lease/advisory
// guard also caps it to one active call across multiple backend instances.
func StartImages(ctx context.Context, st *store.Store, cfg config.Config, interval time.Duration) <-chan struct{} {
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		var nextCleanup time.Time
		for {
			if ctx.Err() != nil {
				return
			}
			// Check once at startup, then at most once per minute. Cleanup
			// failure must not put a historical-task scan on every claim tick.
			if imageSpoolCleanupDue(time.Now(), &nextCleanup) {
				cleanupCtx, stopCleanup := context.WithTimeout(ctx, 10*time.Second)
				if err := cleanupImageSpools(cleanupCtx, st, cfg); err != nil {
					log.Print("image spool cleanup deferred; retained for retry")
				}
				stopCleanup()
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
			task, err := st.ClaimImageTask(ctx)
			if errors.Is(err, store.ErrNotFound) {
				continue
			}
			if err != nil {
				log.Print("image queue read unavailable")
				continue
			}
			imageCtx, cancel := context.WithTimeout(ctx, 5*time.Minute)
			processImageTask(imageCtx, st, cfg, task)
			cancel()
		}
	}()
	return done
}

func imageSpoolCleanupDue(now time.Time, nextCheck *time.Time) bool {
	if !nextCheck.IsZero() && now.Before(*nextCheck) {
		return false
	}
	// Reserve the next interval before attempting I/O, including failed I/O.
	*nextCheck = now.Add(time.Minute)
	return true
}

func processImageTask(ctx context.Context, st *store.Store, cfg config.Config, t *store.ImageTask) {
	objects := st.LoadObjectStore(ctx, cfg)
	fail := func(reason string) bool {
		final, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer stop()
		if err := st.FailTaskUpstreamWithToken(final, t.InternalID, reason, t.ClaimToken); err != nil {
			log.Printf("image failure persistence unavailable task=%s", t.ID)
			return false
		}
		return true
	}
	if t.SpoolPath != "" && t.Deadline != nil && time.Now().After(*t.Deadline) {
		markImageDeliveryReview(ctx, st, t, t.ProviderRequestID, "图片已生成，交付超过等待期限，请管理员核对")
		return
	}
	if t.SpoolPath == "" {
		if !objects.Configured() {
			fail("图片对象存储尚未配置")
			return
		}
		settings, secret, err := st.LoadImageProvider(ctx, cfg.SecretKey)
		if err != nil || strconv.FormatInt(settings.Revision, 10) != t.PricingRevision || settings.BaseURL != t.BaseURL {
			fail("图片接口配置已变化，请重新生成")
			return
		}
		sources := []imageapi.Source{}
		for _, ref := range t.ImageParams.SourceMeta.Refs {
			path, _, remote, err := st.ResolveLocalImage(ctx, t.UserID, ref)
			if err != nil {
				fail("参考图片已失效，请重新选择")
				return
			}
			var data []byte
			if path != "" {
				f, e := os.Open(path)
				if e != nil {
					fail("参考图片不可读取")
					return
				}
				data, err = io.ReadAll(io.LimitReader(f, imageapi.MaxImageBytes+1))
				f.Close()
			} else {
				signed, e := objects.RefreshGetURL(ctx, remote, time.Minute)
				if e != nil {
					fail("参考图片不可读取")
					return
				}
				data, err = readStoredImage(ctx, signed)
			}
			if err != nil || len(data) == 0 || len(data) > imageapi.MaxImageBytes {
				fail("参考图片不可读取或超出限制")
				return
			}
			mime, err := imageapi.ReferenceMIME(data)
			if err != nil {
				fail("参考素材不是有效图片，请重新选择")
				return
			}
			sources = append(sources, imageapi.Source{Data: data, MimeType: mime})
		}
		if err = st.StartImageSubmit(ctx, t); err != nil {
			return
		}
		result, err := imageapi.New(settings.BaseURL, secret).Generate(ctx, imageapi.Request{Model: t.ImageParams.ModelID, Prompt: t.Prompt, Size: t.ImageParams.Size, Quality: t.ImageParams.Quality, References: sources})
		if err != nil {
			var ce *imageapi.CallError
			if errors.As(err, &ce) && ce.Uncertain {
				final, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
				_ = st.ImageSubmissionUnknown(final, t, ce.RequestID)
				stop()
			} else {
				fail("图片生成失败，请检查输入或稍后重试")
			}
			return
		}
		suffix := ".png"
		if result.MimeType == "image/jpeg" {
			suffix = ".jpg"
		}
		if result.MimeType == "image/gif" {
			suffix = ".gif"
		}
		t.Usage = result.Usage
		t.ProviderRequestID = result.RequestID
		dir := filepath.Join(cfg.UploadDir, "image-results")
		if err = os.MkdirAll(dir, 0o700); err != nil {
			markImageDeliveryReview(ctx, st, t, result.RequestID, "图片已生成，本地保存失败，请管理员核对")
			return
		}
		path := filepath.Join(dir, t.ID+suffix)
		if err = os.WriteFile(path, result.Data, 0o600); err != nil {
			_ = os.Remove(path)
			markImageDeliveryReview(ctx, st, t, result.RequestID, "图片已生成，本地保存失败，请管理员核对")
			return
		}
		metadata := store.ImageResult{ID: t.ID + "_1", MimeType: result.MimeType, Width: result.Width, Height: result.Height, SizeBytes: int64(len(result.Data))}
		t.SpoolPath = path
		t.Results = []store.ImageResult{metadata}
		if err = st.StageImageResult(ctx, t, path, metadata, result.Usage, result.RequestID); err != nil {
			markImageDeliveryReview(ctx, st, t, result.RequestID, "图片已生成，本地结果记录保存失败，请管理员恢复交付")
			return
		}
	}
	// Storage retry never calls the paid supplier again. Only server-owned spool
	// paths are accepted, and result metadata survives a process restart.
	if !validImageSpool(cfg.UploadDir, t.ID, t.SpoolPath) || len(t.Results) != 1 {
		markImageDeliveryReview(ctx, st, t, t.ProviderRequestID, "图片交付数据不完整，请管理员核对")
		return
	}
	if !objects.Configured() {
		_ = st.RetryImageStorage(ctx, t)
		return
	}
	file, err := os.Open(t.SpoolPath)
	if err != nil {
		markImageDeliveryReview(ctx, st, t, t.ProviderRequestID, "图片交付文件不可读取，请管理员核对")
		return
	}
	data, err := io.ReadAll(io.LimitReader(file, imageapi.MaxImageBytes+1))
	file.Close()
	if err != nil || len(data) == 0 || len(data) > imageapi.MaxImageBytes {
		markImageDeliveryReview(ctx, st, t, t.ProviderRequestID, "图片交付文件不可读取，请管理员核对")
		return
	}
	result := t.Results[0]
	key := fmt.Sprintf("results/images/%d/%s%s", t.UserID, t.ID, filepath.Ext(t.SpoolPath))
	if err = objects.PutObject(ctx, key, data, result.MimeType); err != nil {
		_ = st.RetryImageStorage(ctx, t)
		return
	}
	result.URL = objects.ObjectURL(key)
	final, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer stop()
	if err = st.CompleteImageTask(final, t, []store.ImageResult{result}, t.Usage, t.ProviderRequestID); err != nil {
		log.Printf("image delivery persistence unavailable task=%s", t.ID)
		return
	}
	if err := cleanupImageSpool(final, st, cfg, store.ImageSpoolCleanup{TaskID: t.InternalID, PublicID: t.ID, Path: t.SpoolPath}); err != nil {
		log.Printf("image spool cleanup deferred task=%s", t.ID)
	}
}

func cleanupImageSpools(ctx context.Context, st *store.Store, cfg config.Config) error {
	items, err := st.PendingImageSpoolCleanup(ctx, 20)
	if err != nil {
		return err
	}
	var cleanupErr error
	for _, item := range items {
		cleanupErr = errors.Join(cleanupErr, cleanupImageSpool(ctx, st, cfg, item))
		if ctx.Err() != nil {
			break
		}
	}
	return cleanupErr
}

func cleanupImageSpool(ctx context.Context, st *store.Store, cfg config.Config, item store.ImageSpoolCleanup) error {
	var removeErr error
	if !validImageSpool(cfg.UploadDir, item.PublicID, item.Path) {
		removeErr = errors.New("invalid task-owned image spool path")
	} else {
		removeErr = removeTrashFile(cfg.UploadDir, item.Path)
		if errors.Is(removeErr, os.ErrNotExist) {
			removeErr = nil
		}
	}
	return errors.Join(removeErr, st.FinishImageSpoolCleanup(ctx, item, removeErr == nil))
}
func markImageDeliveryReview(ctx context.Context, st *store.Store, t *store.ImageTask, request, reason string) {
	final, stop := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer stop()
	if err := st.MarkImageDeliveryReview(final, t, request, reason); err != nil {
		log.Printf("image recovery state unavailable task=%s", t.ID)
	}
}
func validImageSpool(root, id, path string) bool {
	base, err := filepath.Abs(filepath.Join(root, "image-results"))
	if err != nil {
		return false
	}
	actual, err := filepath.Abs(path)
	if err != nil || filepath.Dir(actual) != base {
		return false
	}
	name := filepath.Base(actual)
	return name == id+".png" || name == id+".jpg" || name == id+".gif"
}
func readStoredImage(ctx context.Context, url string) ([]byte, error) {
	if !strings.HasPrefix(url, "https://") && !strings.HasPrefix(url, "http://") {
		return nil, errors.New("storage URL invalid")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, errors.New("storage request invalid")
	}
	client := &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, errors.New("storage read failed")
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		return nil, errors.New("storage read failed")
	}
	return io.ReadAll(io.LimitReader(res.Body, imageapi.MaxImageBytes+1))
}
