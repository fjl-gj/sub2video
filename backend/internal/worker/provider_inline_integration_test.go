package worker

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

// Real isolated PostgreSQL and an HTTP-only fake supplier exercise the locked
// dispatch boundary. No real supplier or production bucket is contacted.
func TestProviderInlineDispatchIntegration(t *testing.T) {
	ctx, st := openWorkerIntegrationStore(t)
	owner, err := st.CreateUserWithWallet(ctx, "inline-owner@example.test", "unused", "owner", "user", 100)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "inline-other@example.test", "unused", "other", "user", 100)
	if err != nil {
		t.Fatal(err)
	}
	picture := inlineReferencePNG(t)
	audioBytes := []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x40\x1f\x00\x00\x80\x3e\x00\x00\x02\x00\x10\x00data\x00\x00\x00\x00")
	makeUpload := func(userID int64, name, mime string, data []byte) store.SourceRefItem {
		t.Helper()
		path := filepath.Join(t.TempDir(), name)
		if err := os.WriteFile(path, data, 0o600); err != nil {
			t.Fatal(err)
		}
		up, err := st.CreateUpload(ctx, userID, "", name, mime, path, int64(len(data)))
		if err != nil {
			t.Fatal(err)
		}
		return store.SourceRefItem{Type: "upload", ID: up.ID}
	}
	first := makeUpload(owner.ID, "first.png", "image/png", picture)
	audio := makeUpload(owner.ID, "reference.wav", "audio/wav", audioBytes)
	audio2Bytes := append(append([]byte{}, audioBytes...), 1, 2)
	audio3Bytes := append(append([]byte{}, audioBytes...), 3, 4)
	audio2 := makeUpload(owner.ID, "reference2.wav", "audio/wav", audio2Bytes)
	audio3 := makeUpload(owner.ID, "reference3.wav", "audio/wav", audio3Bytes)
	foreignUpload := makeUpload(other.ID, "foreign.png", "image/png", picture)
	var objectReads, objectWrites, arbitraryReads atomic.Int32
	objects := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Query().Has("location"):
			w.Header().Set("Content-Type", "application/xml")
			_, _ = io.WriteString(w, `<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>`)
		case r.Method == http.MethodHead:
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPut:
			objectWrites.Add(1)
			_, _ = io.Copy(io.Discard, r.Body)
			w.Header().Set("ETag", `"fixture-etag"`)
		case r.Method == http.MethodGet && r.URL.Path == "/media/owned.png":
			objectReads.Add(1)
			if r.URL.Query().Get("X-Amz-Signature") == "" || r.URL.Query().Get("X-Amz-Signature") == "expired" {
				t.Error("owned object must be read using a refreshed signature")
			}
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(picture)
		default:
			t.Errorf("unexpected object operation: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer objects.Close()
	arbitrary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		arbitraryReads.Add(1)
		_, _ = w.Write(picture)
	}))
	defer arbitrary.Close()
	if err := st.SetSettings(ctx, map[string]string{
		"storage_provider": "minio", "minio_endpoint": objects.URL, "minio_access_key": "fixture",
		"minio_secret_key": "fixture-secret", "minio_bucket": "media", "minio_use_ssl": "false",
	}); err != nil {
		t.Fatal(err)
	}
	makeAsset := func(userID int64, remote string) store.SourceRefItem {
		t.Helper()
		project, err := st.CreateProject(ctx, userID, "inline fixture", "", false)
		if err != nil {
			t.Fatal(err)
		}
		id := store.NewAssetID()
		if _, _, err := st.AddProjectFile(ctx, userID, project.ID, []string{"资产", "素材"}, store.FsItem{
			ID: id, Name: "owned.png", Type: "image", MimeType: "image/png", RemoteURL: remote, SizeBytes: int64(len(picture)),
		}); err != nil {
			t.Fatal(err)
		}
		return store.SourceRefItem{Type: "asset", ID: id}
	}
	last := makeAsset(owner.ID, objects.URL+"/media/owned.png?X-Amz-Signature=expired")
	foreignAsset := makeAsset(other.ID, objects.URL+"/media/owned.png")
	untrustedAsset := makeAsset(owner.ID, arbitrary.URL+"/private.png")
	type submittedRequest struct {
		path string
		body map[string]any
	}
	requests := make(chan submittedRequest, 16)
	var submits atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Error("dispatch should only submit to the fake supplier")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode provider request: %v", err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		requests <- submittedRequest{r.URL.Path, body}
		id := submits.Add(1)
		_, _ = fmt.Fprintf(w, `{"code":"Success","data":{"task_id":"inline-fake-%d","status":"QUEUED"}}`, id)
	}))
	defer provider.Close()
	if _, err := st.Pool.Exec(ctx, `UPDATE suppliers SET token_encrypted='',base_url=$1 WHERE code='autodl'`, provider.URL); err != nil {
		t.Fatal(err)
	}
	// U30 has no seeded price. This isolated fixture supplies one solely to
	// exercise its verified three-audio dispatch contract without real supply.
	if _, err := st.Pool.Exec(ctx, `INSERT INTO supplier_cost_rules(public_id,execution_id,resolution,generate_audio,price_per_sec_peak,price_per_sec_offpeak,currency,version,status)
SELECT 'inline_u30_audio',id,'768P',TRUE,0.03,0.02,'CNY','test-v1','active' FROM supplier_executions WHERE workflow_code='minimax_h3_zm_u30'`); err != nil {
		t.Fatal(err)
	}
	runner := &Runner{Store: st, Cfg: config.Config{AutoDLToken: "isolated-fake-provider", AutoDLBaseURL: provider.URL}}
	newTask := func(mode string, meta store.SourceMeta, withAudio bool) *store.ProviderTask {
		t.Helper()
		out, err := st.CreateTaskDirect(ctx, owner.ID, store.DirectTaskInput{
			DirectRouteRequest: store.DirectRouteRequest{ModeID: mode, ModelID: "mdl_h3", DurationSeconds: 1,
				Resolution: "768P", AspectRatio: "16:9", GenerateAudio: withAudio, SupplierTokenFallback: "isolated-fake-provider"},
			ClientRequestID: "inline-" + store.NewPublicID(), Prompt: "reference contract", SourceMeta: meta,
		})
		if err != nil {
			t.Fatal(err)
		}
		pending, err := st.ListPendingProviderTasks(ctx, 30)
		if err != nil {
			t.Fatal(err)
		}
		for _, task := range pending {
			if task.PublicID == out.Task.ID {
				return &task
			}
		}
		t.Fatal("created task was not pending")
		return nil
	}
	dispatch := func(task *store.ProviderTask) error {
		t.Helper()
		claimed, token, err := st.ClaimTaskForDispatchWithToken(ctx, task.ID)
		if err != nil || !claimed {
			t.Fatalf("claim dispatch: claimed=%v err=%v", claimed, err)
		}
		return runner.dispatchLockedOffering(ctx, task, token)
	}
	receiveRequest := func() submittedRequest {
		t.Helper()
		select {
		case req := <-requests:
			return req
		case <-time.After(5 * time.Second):
			t.Fatal("dispatch did not reach the expected fake supplier submission")
			return submittedRequest{}
		}
	}
	for _, tc := range []struct {
		workflow, mode string
		meta           store.SourceMeta
		fields         []string
	}{
		{"minimax_h3_lightx2v_no_pic", "mode_text_to_video", store.SourceMeta{}, nil},
		{"minimax_h3_lightx2v", "mode_first_last", store.SourceMeta{First: &first, Last: &last}, []string{"first_frame", "last_frame"}},
		{"minimax_h3_zm_u08", "mode_multi_image", store.SourceMeta{Refs: []store.SourceRefItem{first, last}, Audio: &audio}, []string{"ref_image_0", "ref_image_1", "ref_audio_0"}},
		{"minimax_h3_zm_u24", "mode_multi_image", store.SourceMeta{Refs: []store.SourceRefItem{first, last}, Audio: &audio}, []string{"ref_image_0", "ref_image_1", "ref_audio_0"}},
		{"minimax_h3_zm_u08", "mode_multi_image", store.SourceMeta{Refs: []store.SourceRefItem{first}, Audios: []store.SourceRefItem{audio, audio2, audio3}}, []string{"ref_image_0", "ref_audio_0", "ref_audio_1", "ref_audio_2"}},
		{"minimax_h3_zm_u24", "mode_multi_image", store.SourceMeta{Refs: []store.SourceRefItem{first}, Audios: []store.SourceRefItem{audio, audio2, audio3}}, []string{"ref_image_0", "ref_audio_0", "ref_audio_1", "ref_audio_2"}},
		{"minimax_h3_zm_u30", "mode_multi_image", store.SourceMeta{Refs: []store.SourceRefItem{first}, Audios: []store.SourceRefItem{audio, audio2, audio3}}, []string{"ref_image_0", "ref_audio_0", "ref_audio_1", "ref_audio_2"}},
	} {
		t.Run(tc.workflow, func(t *testing.T) {
			if tc.mode == "mode_multi_image" {
				if _, err := st.Pool.Exec(ctx, `UPDATE supplier_executions SET enabled=(workflow_code=$1) WHERE mode_id=(SELECT id FROM creation_modes WHERE public_id=$2)`, tc.workflow, tc.mode); err != nil {
					t.Fatal(err)
				}
			}
			task := newTask(tc.mode, tc.meta, tc.meta.HasReferenceAudio())
			if providerWorkflowCode(task) != tc.workflow {
				t.Fatalf("unexpected locked workflow: %s", providerWorkflowCode(task))
			}
			if err := dispatch(task); err != nil {
				t.Fatal(err)
			}
			req := receiveRequest()
			if !strings.HasSuffix(req.path, "/"+tc.workflow) || req.body["resolution"] != "768p横" || req.body["duration"] != float64(1) || req.body["prompt"] != task.Prompt || len(req.body) != 3+len(tc.fields) {
				t.Fatalf("supplier request lost locked schema fields: path=%s keys=%d", req.path, len(req.body))
			}
			for _, field := range tc.fields {
				want := "data:image/png;base64," + base64.StdEncoding.EncodeToString(picture)
				if field == "ref_audio_0" {
					want = "data:audio/wav;base64," + base64.StdEncoding.EncodeToString(audioBytes)
				}
				if field == "ref_audio_1" {
					want = "data:audio/wav;base64," + base64.StdEncoding.EncodeToString(audio2Bytes)
				}
				if field == "ref_audio_2" {
					want = "data:audio/wav;base64," + base64.StdEncoding.EncodeToString(audio3Bytes)
				}
				if req.body[field] != want {
					t.Errorf("%s did not contain the owned source bytes with the expected MIME", field)
				}
			}
		})
	}
	if objectReads.Load() != 3 || objectWrites.Load() != 0 {
		t.Fatalf("inline media should only read existing owned objects: reads=%d writes=%d", objectReads.Load(), objectWrites.Load())
	}
	for _, tc := range []struct {
		name string
		ref  store.SourceRefItem
	}{
		{"foreign upload", foreignUpload}, {"foreign asset", foreignAsset}, {"untrusted URL in owned asset", untrustedAsset},
	} {
		t.Run(tc.name, func(t *testing.T) {
			task := newTask("mode_first_last", store.SourceMeta{First: &first, Last: &first}, false)
			// Simulate a stale/corrupt reference snapshot at the worker boundary;
			// reference ownership must be checked again before provider submission.
			task.SourceMeta.First = &tc.ref
			before := submits.Load()
			if err := dispatch(task); err == nil || submits.Load() != before {
				t.Fatal("invalid reference must fail before any supplier POST")
			}
		})
	}
	if arbitraryReads.Load() != 0 {
		t.Fatal("owned asset metadata must not authorize fetching arbitrary URLs")
	}
	t.Run("normal audio mapping remains frozen", func(t *testing.T) {
		task := &store.ProviderTask{UserID: owner.ID, WorkflowCode: "minimax_h3_zm_u24", DurationSec: 7,
			SourceMeta:       store.SourceMeta{Refs: []store.SourceRefItem{first}, Audio: &audio},
			ParameterMapping: map[string]any{"audioField": "ref_audio_1", "audioDurationField": "reference_duration"}}
		body := map[string]any{}
		if err := runner.attachInlineReferences(ctx, task, body); err != nil {
			t.Fatal(err)
		}
		if body["ref_audio_1"] != "data:audio/wav;base64,"+base64.StdEncoding.EncodeToString(audioBytes) || body["reference_duration"] != 7 || body["ref_audio_0"] != nil {
			t.Fatal("configured reference audio field/duration mapping changed")
		}
	})
	t.Run("unknown workflow retains URL request", func(t *testing.T) {
		task := newTask("mode_first_last", store.SourceMeta{First: &first, Last: &first}, false)
		task.WorkflowCode, task.UpstreamWorkflowID = "unverified-workflow", "unverified-workflow"
		if err := dispatch(task); err != nil {
			t.Fatal(err)
		}
		req := receiveRequest()
		if !strings.HasSuffix(req.path, "/unverified-workflow") || req.body["resolution"] != "736p横" {
			t.Fatal("unverified workflow request mapping changed")
		}
		for _, field := range []string{"first_frame", "last_frame"} {
			url, _ := req.body[field].(string)
			if !strings.HasPrefix(url, objects.URL+"/media/sources/") || !strings.Contains(url, "X-Amz-Signature=") {
				t.Errorf("legacy %s must retain its signed object URL", field)
			}
		}
		if objectWrites.Load() != 2 {
			t.Fatalf("legacy URL workflow should retain its two source uploads: %d", objectWrites.Load())
		}
	})
}
