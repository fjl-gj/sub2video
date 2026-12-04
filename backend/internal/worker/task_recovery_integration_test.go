package worker

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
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

func TestWorkerDeadlineFinalQueryIntegration(t *testing.T) {
	ctx, st := openWorkerIntegrationStore(t)
	objects := newWorkerDeliveryFixture(t)
	configureWorkerDelivery(t, ctx, st, objects)
	var queries, submissions atomic.Int32
	var answer atomic.Value
	answer.Store("SUCCESS")
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			submissions.Add(1)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		queries.Add(1)
		if answer.Load().(string) == "NETWORK_FAILURE" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = fmt.Fprintf(w, `{"code":"Success","data":{"task_id":"final-query","status":%q,"results":[{"url":%q}]}}`, answer.Load().(string), objects.server.URL+"/media/1")
	}))
	defer provider.Close()
	if _, err := st.Pool.Exec(ctx, `UPDATE suppliers SET base_url=$1,token_encrypted='' WHERE code='autodl'`, provider.URL); err != nil {
		t.Fatal(err)
	}
	runner := &Runner{Store: st, Cfg: config.Config{AutoDLToken: "isolated-fake-provider", AutoDLBaseURL: provider.URL}}
	for _, status := range []string{"SUCCESS", "NETWORK_FAILURE", "FAILED"} {
		t.Run(status, func(t *testing.T) {
			id, created := newWorkerIntegrationTask(t, ctx, st)
			if _, err := st.Pool.Exec(ctx, `UPDATE generation_tasks SET status='running',upstream_task_id='final-query',upstream_status='RUNNING',execution_deadline=NOW()-INTERVAL '1 second' WHERE id=$1`, id); err != nil {
				t.Fatal(err)
			}
			answer.Store(status)
			before := queries.Load()
			if err := runner.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			if err := runner.Tick(ctx); err != nil {
				t.Fatal(err)
			}
			var taskStatus, upstream string
			var refunds int
			if err := st.Pool.QueryRow(ctx, `SELECT status,upstream_status,(SELECT COUNT(*) FROM wallet_ledger WHERE ref_id=$2 AND type='task_refund') FROM generation_tasks WHERE id=$1`, id, created.Task.ID).Scan(&taskStatus, &upstream, &refunds); err != nil {
				t.Fatal(err)
			}
			expectedStatus, expectedUpstream, expectedRefunds := "completed", "SUCCESS", 0
			if status == "FAILED" {
				expectedStatus, expectedUpstream, expectedRefunds = "failed", "FAILED", 1
			} else if status == "NETWORK_FAILURE" {
				expectedStatus, expectedUpstream = "running", "EXECUTION_REVIEW"
			}
			if taskStatus != expectedStatus || upstream != expectedUpstream || refunds != expectedRefunds || queries.Load() != before+1 || submissions.Load() != 0 {
				t.Fatalf("final query result: status=%s upstream=%s refunds=%d queries=%d submits=%d", taskStatus, upstream, refunds, queries.Load()-before, submissions.Load())
			}
		})
	}
}

func TestWorkerImageKnownSuccessPersistenceFailuresIntegration(t *testing.T) {
	ctx, st := openWorkerIntegrationStore(t)
	u, err := st.CreateUserWithWallet(ctx, "image-recovery@example.test", "unused", "Image", "Image", 10)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `UPDATE users SET role='admin' WHERE id=$1`, u.ID); err != nil {
		t.Fatal(err)
	}
	project, err := st.ResolveCurrentProjectID(ctx, u.ID)
	if err != nil {
		t.Fatal(err)
	}
	var picture bytes.Buffer
	if err := png.Encode(&picture, image.NewRGBA(image.Rect(0, 0, 2, 1))); err != nil {
		t.Fatal(err)
	}
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		_ = json.NewEncoder(w).Encode(map[string]any{"generation_id": "known-generation", "data": []any{map[string]any{"b64_json": base64.StdEncoding.EncodeToString(picture.Bytes())}}, "usage": map[string]any{"total_tokens": 9}})
	}))
	defer provider.Close()
	objects := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Has("location") {
			w.Header().Set("Content-Type", "application/xml")
			_, _ = io.WriteString(w, `<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>`)
		} else if r.Method == http.MethodPut {
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("ETag", `"fixture-etag"`)
		} else if r.Method != http.MethodHead {
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer objects.Close()
	if err := st.SetSettings(ctx, map[string]string{"storage_provider": "minio", "minio_endpoint": objects.URL, "minio_access_key": "fixture", "minio_secret_key": "fixture-secret", "minio_bucket": "media", "minio_use_ssl": "false"}); err != nil {
		t.Fatal(err)
	}
	settings := store.DefaultImageSettings()
	settings.Enabled, settings.BaseURL, settings.APIKey = true, provider.URL+"/v1", "fixture-token"
	settings.Models[0].Enabled = true
	settings.Models[0].Prices = []store.ImagePrice{{Size: "1024x1024", Quality: "low", PricePerImage: 0.25}}
	settings, err = st.SaveImageSettings(ctx, "fixture-secret", settings)
	if err != nil {
		t.Fatal(err)
	}
	for _, scenario := range []string{"local_write", "stage_record"} {
		t.Run(scenario, func(t *testing.T) {
			created, err := st.CreateImageTask(ctx, u.ID, store.ImageTaskInput{ImageParams: store.ImageParams{ModelID: "gpt-image-2", Size: "1024x1024", Quality: "low", Count: 1}, Prompt: "fixture", ProjectID: project, ClientRequestID: "image-recovery-" + scenario, PricingRevision: fmt.Sprint(settings.Revision)})
			if err != nil {
				t.Fatal(err)
			}
			cfg := config.Config{SecretKey: "fixture-secret", UploadDir: t.TempDir()}
			if scenario == "local_write" {
				if err := os.WriteFile(filepath.Join(cfg.UploadDir, "image-results"), []byte("directory blocked"), 0o600); err != nil {
					t.Fatal(err)
				}
			} else {
				if _, err := st.Pool.Exec(ctx, `CREATE FUNCTION reject_image_stage() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF OLD.upstream_status='SUBMITTING' AND NEW.upstream_status='WAITING_STORAGE' THEN RAISE EXCEPTION 'injected stage failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER reject_image_stage BEFORE UPDATE ON generation_tasks FOR EACH ROW EXECUTE FUNCTION reject_image_stage()`); err != nil {
					t.Fatal(err)
				}
			}
			task, err := st.ClaimImageTask(ctx)
			if err != nil {
				t.Fatal(err)
			}
			before := calls.Load()
			processImageTask(ctx, st, cfg, task)
			detail, err := st.GetAdminTaskDetail(ctx, created.Task.ID)
			if err != nil || detail["upstreamStatus"] != "DELIVERY_REVIEW" || calls.Load() != before+1 {
				t.Fatalf("known success mislabeled: state=%v calls=%d err=%v", detail["upstreamStatus"], calls.Load()-before, err)
			}
			if _, err := st.ClaimImageTask(ctx); !errors.Is(err, store.ErrNotFound) {
				t.Fatalf("known result was automatically re-submitted: %v", err)
			}
			in := store.TaskReconciliationInput{Action: "refund_accepted", Evidence: "供应商已生成结果，本地持久化失败，确认承担成本退款", Confirmed: true, RecoveryVersion: detail["recoveryVersion"].(string)}
			if scenario == "stage_record" {
				if _, err := st.Pool.Exec(ctx, `DROP TRIGGER reject_image_stage ON generation_tasks`); err != nil {
					t.Fatal(err)
				}
				state, err := st.GetImageTask(ctx, u.ID, created.Task.ID)
				if err != nil || state.SpoolPath == "" || len(state.Results) != 1 {
					t.Fatalf("fallback lost staged file: %+v %v", state, err)
				}
				in.Action = "retry_delivery"
				in.ImageDelivery = &store.ImageDeliveryRecovery{Path: state.SpoolPath, Result: state.Results[0]}
			}
			if _, err := st.ReconcileTaskSubmission(ctx, u.ID, created.Task.ID, in); err != nil {
				t.Fatal(err)
			}
			if scenario == "stage_record" {
				reclaimed, err := st.ClaimImageTask(ctx)
				if err != nil {
					t.Fatal(err)
				}
				processImageTask(ctx, st, cfg, reclaimed)
				state, err := st.GetImageTask(ctx, u.ID, created.Task.ID)
				if err != nil || state.Status != "已完成" || calls.Load() != before+1 {
					t.Fatalf("paid generation repeated or recovery failed: calls=%d state=%+v err=%v", calls.Load()-before, state, err)
				}
				if _, err := os.Stat(reclaimed.SpoolPath); !os.IsNotExist(err) {
					t.Fatal("recovered spool not cleaned up")
				}
			}
		})
	}
	if balance, _ := st.GetBalance(ctx, u.ID); balance != 9.75 {
		t.Fatalf("image persistence recovery changed billing: %v", balance)
	}
}
