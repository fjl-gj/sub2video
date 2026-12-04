package worker

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func TestImageWorkerDurableSpoolRecoveryWithoutPaidResubmissionIntegration(t *testing.T) {
	ctx, st := openWorkerIntegrationStore(t)
	u, err := st.CreateUserWithWallet(ctx, "image-worker@example.test", "unused", "Image", "Image", 10)
	if err != nil {
		t.Fatal(err)
	}
	project, err := st.ResolveCurrentProjectID(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	var encoded bytes.Buffer
	if err = png.Encode(&encoded, image.NewRGBA(image.Rect(0, 0, 2, 1))); err != nil {
		t.Fatal(err)
	}
	picture := encoded.Bytes()
	var calls, puts atomic.Int32
	var storageUnavailable atomic.Bool
	storageUnavailable.Store(true)
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/images/edits" {
			t.Error("wrong reference edit path")
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
		}
		if files := r.MultipartForm.File["image[]"]; len(files) != 1 || files[0].Header.Get("Content-Type") != "image/png" {
			t.Error("legacy asset MIME was not detected from image bytes")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"generation_id": "gen-image-worker", "data": []any{map[string]any{"b64_json": base64.StdEncoding.EncodeToString(picture)}}, "usage": map[string]any{"input_tokens": 1, "output_tokens": 2, "total_tokens": 3}})
	}))
	defer provider.Close()
	objects := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Query().Has("location"):
			w.Header().Set("Content-Type", "application/xml")
			_, _ = io.WriteString(w, `<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>`)
		case r.Method == http.MethodPut:
			puts.Add(1)
			if storageUnavailable.Load() {
				w.WriteHeader(403)
				_, _ = io.WriteString(w, `<Error><Code>AccessDenied</Code><Message>fixture storage unavailable</Message></Error>`)
				return
			}
			if r.Header.Get("Content-Type") != "image/png" {
				t.Error("image output saved using wrong MIME")
			}
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("ETag", `"fixture-etag"`)
		case r.Method == http.MethodHead:
			w.WriteHeader(200)
		default:
			w.WriteHeader(400)
		}
	}))
	defer objects.Close()
	if err = st.SetSettings(ctx, map[string]string{"storage_provider": "minio", "minio_endpoint": objects.URL, "minio_access_key": "fixture", "minio_secret_key": "fixture-secret", "minio_bucket": "media", "minio_use_ssl": "false"}); err != nil {
		t.Fatal(err)
	}
	secret := "image-worker-fixture-secret"
	settings := store.DefaultImageSettings()
	settings.Enabled = true
	settings.BaseURL = provider.URL + "/v1"
	settings.APIKey = "fixture-token"
	settings.Models[0].Enabled = true
	settings.Models[0].SupportsReference = true
	settings.Models[0].Prices = []store.ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
	settings, err = st.SaveImageSettings(ctx, secret, settings)
	if err != nil {
		t.Fatal(err)
	}
	legacyPath := filepath.Join(t.TempDir(), "legacy-no-extension")
	if err = os.WriteFile(legacyPath, picture, 0o600); err != nil {
		t.Fatal(err)
	}
	legacyID := store.NewAssetID()
	if _, _, err = st.AddProjectFile(ctx, u.ID, project, []string{"资产", "素材"}, store.FsItem{ID: legacyID, Name: "legacy.png", Type: "image", StoragePath: legacyPath, MimeType: ""}); err != nil {
		t.Fatal(err)
	}
	created, err := st.CreateImageTask(ctx, u.ID, store.ImageTaskInput{ImageParams: store.ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1, SourceMeta: store.SourceMeta{Refs: []store.SourceRefItem{{Type: "asset", ID: legacyID}}}}, Prompt: "fixture", ProjectID: project, ClientRequestID: "image-worker-fixture-001", PricingRevision: fmt.Sprint(settings.Revision)})
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{SecretKey: secret, UploadDir: t.TempDir()}
	task, err := st.ClaimImageTask(ctx)
	if err != nil {
		t.Fatal(err)
	}
	processImageTask(ctx, st, cfg, task)
	state, err := st.GetImageTask(ctx, u.ID, created.Task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 || state.Status != "生成中" || state.SpoolPath == "" || state.ReviewRequired {
		t.Fatalf("successful generation lost during storage failure: calls=%d state=%+v", calls.Load(), state)
	}
	if _, err = os.Stat(state.SpoolPath); err != nil {
		t.Fatal("durable spool missing")
	}
	if _, err = st.Pool.Exec(ctx, `UPDATE generation_tasks SET execution_deadline=NOW()-INTERVAL '1 second',claim_expires_at=NOW()-INTERVAL '1 second',next_poll_at=NOW() WHERE public_id=$1`, created.Task.ID); err != nil {
		t.Fatal(err)
	}
	deadlineTask, err := st.ClaimImageTask(ctx)
	if err != nil {
		t.Fatal(err)
	}
	processImageTask(ctx, st, cfg, deadlineTask)
	detail, err := st.GetAdminTaskDetail(ctx, created.Task.ID)
	if err != nil || detail["upstreamStatus"] != "DELIVERY_REVIEW" || calls.Load() != 1 {
		t.Fatalf("overdue generated image not held for review: state=%v calls=%d err=%v", detail["upstreamStatus"], calls.Load(), err)
	}
	if _, err = st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, u.ID); err != nil {
		t.Fatal(err)
	}
	_, err = st.ReconcileTaskSubmission(ctx, u.ID, created.Task.ID, store.TaskReconciliationInput{
		Action: "retry_delivery", Evidence: "确认本地结果图片完整，恢复交付已生成的图片", Confirmed: true, RecoveryVersion: detail["recoveryVersion"].(string),
		ImageDelivery: &store.ImageDeliveryRecovery{Path: state.SpoolPath, Result: state.Results[0]},
	})
	if err != nil {
		t.Fatal(err)
	}
	storageUnavailable.Store(false)
	reclaimed, err := st.ClaimImageTask(ctx)
	if err != nil {
		t.Fatal(err)
	}
	spool := reclaimed.SpoolPath
	processImageTask(ctx, st, cfg, reclaimed)
	state, err = st.GetImageTask(ctx, u.ID, created.Task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 1 || state.Status != "已完成" || len(state.Results) != 1 || state.Results[0].MimeType != "image/png" || state.Results[0].Width <= 0 || state.Results[0].Height <= 0 || state.SpoolPath != "" {
		t.Fatalf("image recovery failed: calls=%d result=%+v", calls.Load(), state)
	}
	if _, err = os.Stat(spool); !os.IsNotExist(err) {
		t.Fatal("delivered spool not removed")
	}
	balance, _ := st.GetBalance(ctx, u.ID)
	if balance != 9.75 {
		t.Fatal("storage retry changed wallet charge")
	}
}

func TestImageWorkerChangedConfigurationRefundsBeforeSubmitIntegration(t *testing.T) {
	ctx, st := openWorkerIntegrationStore(t)
	u, err := st.CreateUserWithWallet(ctx, "image-change@example.test", "unused", "Image", "Image", 10)
	if err != nil {
		t.Fatal(err)
	}
	project, _ := st.ResolveCurrentProjectID(ctx, u.ID)
	var calls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls.Add(1); w.WriteHeader(500) }))
	defer server.Close()
	cfg := store.DefaultImageSettings()
	cfg.Enabled = true
	cfg.BaseURL = server.URL + "/v1"
	cfg.APIKey = "old-fixture"
	cfg.Models[0].Enabled = true
	cfg.Models[0].Prices = []store.ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
	cfg, err = st.SaveImageSettings(ctx, "fixture-secret", cfg)
	if err != nil {
		t.Fatal(err)
	}
	created, err := st.CreateImageTask(ctx, u.ID, store.ImageTaskInput{ImageParams: store.ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1}, Prompt: "fixture", ProjectID: project, ClientRequestID: "image-config-fixture-01", PricingRevision: fmt.Sprint(cfg.Revision)})
	if err != nil {
		t.Fatal(err)
	}
	if err = st.SetSettings(ctx, map[string]string{"storage_provider": "minio", "minio_endpoint": "127.0.0.1:10000", "minio_access_key": "fixture", "minio_secret_key": "fixture", "minio_bucket": "media"}); err != nil {
		t.Fatal(err)
	}
	cfg.Models[0].Prices[0].PricePerImage = 0.5
	if _, err = st.SaveImageSettings(ctx, "fixture-secret", cfg); err != nil {
		t.Fatal(err)
	}
	task, err := st.ClaimImageTask(ctx)
	if err != nil {
		t.Fatal(err)
	}
	processImageTask(ctx, st, config.Config{SecretKey: "fixture-secret", UploadDir: t.TempDir()}, task)
	state, err := st.GetImageTask(ctx, u.ID, created.Task.ID)
	if err != nil || state.Status != "失败" || calls.Load() != 0 {
		t.Fatal("changed configuration submitted to supplier", err)
	}
	balance, _ := st.GetBalance(ctx, u.ID)
	if balance != 10 {
		t.Fatal("configuration rejection not refunded")
	}
}
