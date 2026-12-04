package worker

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/storage/blob"
	"github.com/sbu2video/backend/internal/store"
)

func TestBuildProviderRequestBodyFiltersWorkflowParameters(t *testing.T) {
	task := &store.ProviderTask{
		Prompt: "portrait speaking to camera", DurationSec: 12, Resolution: "768P", AspectRatio: "16:9",
		GenerateAudio: true, ExecutionType: "workflow",
		ParameterMapping: map[string]any{"omit": []any{"prompt", "duration"}},
	}

	body, err := buildProviderRequestBody(task)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := body["prompt"]; ok {
		t.Fatalf("workflow body must omit prompt: %#v", body)
	}
	if _, ok := body["duration"]; ok {
		t.Fatalf("workflow body must omit duration: %#v", body)
	}
	if _, ok := body["generate_audio"]; ok {
		t.Fatalf("workflow body must not receive generic generate_audio: %#v", body)
	}
	if body["resolution"] == "" {
		t.Fatalf("workflow body must retain resolution: %#v", body)
	}
}

func TestBuildProviderRequestBodyKeepsAPIGeneratedAudioFlag(t *testing.T) {
	task := &store.ProviderTask{
		Prompt: "cinematic city", DurationSec: 5, Resolution: "480P", AspectRatio: "9:16",
		GenerateAudio: true, ExecutionType: "api",
	}

	body, err := buildProviderRequestBody(task)
	if err != nil {
		t.Fatal(err)
	}
	if body["generate_audio"] != true {
		t.Fatalf("API body must retain generated audio flag: %#v", body)
	}
	if body["prompt"] != task.Prompt || body["duration"] != task.DurationSec {
		t.Fatalf("API body lost generic fields: %#v", body)
	}
}

func TestBuildU30RequestFromExecutionSnapshot(t *testing.T) {
	// ParameterMapping is decoded from the immutable task execution snapshot,
	// where JSON numbers become float64 values.
	var snapshot struct {
		ParameterMapping map[string]any `json:"parameterMapping"`
	}
	if err := json.Unmarshal([]byte(`{"parameterMapping":{"seed":548628410878779}}`), &snapshot); err != nil {
		t.Fatal(err)
	}
	task := &store.ProviderTask{
		Prompt: "continuous phone operation", DurationSec: 6, Resolution: "768P", AspectRatio: "16:9",
		ExecutionType: "workflow", WorkflowCode: "minimax_h3_zm_u30",
		ParameterMapping: snapshot.ParameterMapping,
	}
	body, err := buildProviderRequestBody(task)
	if err != nil {
		t.Fatal(err)
	}
	if body["resolution"] != "768p横" || body["seed"] != int64(548628410878779) {
		t.Fatalf("U30 snapshot parameters not preserved: %#v", body)
	}
	if body["prompt"] != task.Prompt || body["duration"] != task.DurationSec {
		t.Fatalf("U30 body lost content parameters: %#v", body)
	}
	if _, exists := body["generate_audio"]; exists {
		t.Fatalf("U30 workflow received an unsupported generic flag: %#v", body)
	}
}

func TestBuildProviderRequestUsesVerifiedWorkflowMapping(t *testing.T) {
	for _, workflow := range []string{"minimax_h3_zm_u24", "minimax_h3_zm_u08", "minimax_h3_lightx2v", "minimax_h3_lightx2v_no_pic"} {
		t.Run(workflow, func(t *testing.T) {
			task := &store.ProviderTask{
				Resolution: "768P", AspectRatio: "16:9", ExecutionType: "workflow", WorkflowCode: workflow,
			}
			body, err := buildProviderRequestBody(task)
			if err != nil {
				t.Fatal(err)
			}
			if body["resolution"] != "768p横" {
				t.Fatalf("verified workflow mapping missing: %#v", body)
			}
			if _, exists := body["seed"]; exists {
				t.Fatalf("legacy workflow received an unconfigured seed: %#v", body)
			}
		})
	}
}

func TestBuildU30RequestUsesLegacyWorkflowIDFallback(t *testing.T) {
	task := &store.ProviderTask{
		Resolution: "960P", AspectRatio: "9:16", ExecutionType: "workflow", UpstreamWorkflowID: "minimax_h3_zm_u30",
	}
	body, err := buildProviderRequestBody(task)
	if err != nil {
		t.Fatal(err)
	}
	if body["resolution"] != "960p竖" {
		t.Fatalf("workflow fallback did not select U30 mapping: %#v", body)
	}
	if _, exists := body["seed"]; exists {
		t.Fatalf("unconfigured U30 seed must remain omitted: %#v", body)
	}
}

func TestBuildU30RequestRejectsUnsupportedSettings(t *testing.T) {
	for _, test := range []struct {
		name, resolution, aspect string
	}{
		{"square", "768P", "1:1"},
		{"legacy736", "736P", "16:9"},
		{"unsupported1080", "1080P", "16:9"},
	} {
		t.Run(test.name, func(t *testing.T) {
			_, err := buildProviderRequestBody(&store.ProviderTask{
				Resolution: test.resolution, AspectRatio: test.aspect, WorkflowCode: "minimax_h3_zm_u30",
			})
			if err == nil {
				t.Fatal("unsupported U30 settings must fail before submitting to the provider")
			}
		})
	}
}

func TestU30SeedValidation(t *testing.T) {
	for _, test := range []struct {
		name  string
		value any
		want  int64
		valid bool
	}{
		{"zero", 0, 0, true},
		{"maximumSnapshotNumber", float64(999999999999999), 999999999999999, true},
		{"jsonNumber", json.Number("12345"), 12345, true},
		{"integer64", int64(12345), 12345, true},
		{"fractional", 1.5, 0, false},
		{"negative", -1, 0, false},
		{"tooLargeInteger", int64(1000000000000000), 0, false},
		{"tooLargeFloat", float64(1000000000000000), 0, false},
		{"string", "12345", 0, false},
		{"null", nil, 0, false},
		{"nan", math.NaN(), 0, false},
		{"infinite", math.Inf(1), 0, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			got, err := u30Seed(test.value)
			if (err == nil) != test.valid || (test.valid && got != test.want) {
				t.Fatalf("seed validation got=%d err=%v, want=%d valid=%t", got, err, test.want, test.valid)
			}
		})
	}
	_, err := buildProviderRequestBody(&store.ProviderTask{
		Resolution: "768P", AspectRatio: "16:9", WorkflowCode: "minimax_h3_zm_u30",
		ParameterMapping: map[string]any{"seed": 1.5},
	})
	if err == nil {
		t.Fatal("invalid configured seed must fail request construction")
	}
}

type inlineReferenceObjects struct {
	blob.Store
	url, storedURL string
	err            error
}

func (*inlineReferenceObjects) Configured() bool { return true }

func (s *inlineReferenceObjects) RefreshGetURL(_ context.Context, storedURL string, _ time.Duration) (string, error) {
	s.storedURL = storedURL
	return s.url, s.err
}

func inlineReferencePNG(t *testing.T) []byte {
	t.Helper()
	data, err := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jF9sAAAAASUVORK5CYII=")
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestProviderInlineLocalReferencePreservesBytesAndBudget(t *testing.T) {
	data := inlineReferencePNG(t)
	path := filepath.Join(t.TempDir(), "reference.png")
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	url, size, err := inlineProviderReference(context.Background(), nil, path, "image/png", "", "image", int64(len(data)))
	if err != nil {
		t.Fatal(err)
	}
	want := "data:image/png;base64," + base64.StdEncoding.EncodeToString(data)
	if url != want || size != int64(len(data)) {
		t.Fatalf("inline reference changed source bytes: size=%d", size)
	}
	if _, _, err := inlineProviderReference(context.Background(), nil, path, "image/png", "", "image", int64(len(data)-1)); err == nil {
		t.Fatal("reference exceeding remaining aggregate media budget must fail")
	}
	if _, _, err := inlineProviderReference(context.Background(), nil, path, "image/jpeg", "", "image", int64(len(data))); err == nil {
		t.Fatal("image MIME mismatch must fail before upstream submission")
	}
	if _, _, err := inlineProviderReference(context.Background(), nil, path, "video/mp4", "", "audio", int64(len(data))); err == nil {
		t.Fatal("unsupported U30 audio input must fail before upstream submission")
	}
}

func TestProviderInlineRemoteReferenceUsesBackendObjectRead(t *testing.T) {
	data := inlineReferencePNG(t)
	var gets int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gets++
		if r.Method != http.MethodGet || r.URL.Path != "/bucket/reference.png" || r.URL.Query().Get("signature") != "fresh" {
			t.Error("object read did not use the freshly signed URL")
		}
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(data)
	}))
	defer server.Close()
	objects := &inlineReferenceObjects{url: server.URL + "/bucket/reference.png?signature=fresh"}
	storedURL := server.URL + "/bucket/reference.png?signature=expired"
	url, size, err := inlineProviderReference(context.Background(), objects, "", "image/png", storedURL, "image", 50<<20)
	if err != nil {
		t.Fatal(err)
	}
	if gets != 1 || objects.storedURL != storedURL || size != int64(len(data)) || url != "data:image/png;base64,"+base64.StdEncoding.EncodeToString(data) {
		t.Fatalf("backend object read did not preserve the owned reference: gets=%d size=%d", gets, size)
	}
}

func TestProviderInlineReferenceRejectsUntrustedObjectAndRedirect(t *testing.T) {
	objects := &inlineReferenceObjects{err: errors.New("untrusted address?signature=private")}
	_, _, err := inlineProviderReference(context.Background(), objects, "", "image/png", "untrusted", "image", 50<<20)
	if err == nil || strings.Contains(err.Error(), "private") {
		t.Fatal("untrusted object must fail without exposing signed query content")
	}
	var redirected bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirected" {
			redirected = true
		}
		http.Redirect(w, r, "/redirected", http.StatusFound)
	}))
	defer server.Close()
	objects = &inlineReferenceObjects{url: server.URL + "/object"}
	_, _, err = inlineProviderReference(context.Background(), objects, "", "image/png", "owned-object", "image", 50<<20)
	if err == nil || redirected {
		t.Fatal("inline object reads must not follow a redirect outside the signed object request")
	}
}

func TestProviderInlineReferenceHonorsCancellation(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	_, _, err := inlineProviderReference(ctx, nil, "", "image/png", "", "image", 50<<20)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("cancellation lost: %v", err)
	}
}

func TestInlineReferenceFieldsPreservesWorkflowContracts(t *testing.T) {
	first := store.SourceRefItem{Type: "upload", ID: "first"}
	last := store.SourceRefItem{Type: "asset", ID: "last"}
	audio := store.SourceRefItem{Type: "upload", ID: "audio"}
	audio2 := store.SourceRefItem{Type: "upload", ID: "audio2"}
	audio3 := store.SourceRefItem{Type: "upload", ID: "audio3"}
	for _, tc := range []struct {
		name, workflow string
		meta           store.SourceMeta
		mapping        map[string]any
		want           []providerReference
	}{
		{"keyframes", "minimax_h3_lightx2v", store.SourceMeta{First: &first, Last: &last}, nil,
			[]providerReference{{"first_frame", "image", first}, {"last_frame", "image", last}}},
		{"legacy last fallback", "minimax_h3_lightx2v", store.SourceMeta{First: &first}, nil,
			[]providerReference{{"first_frame", "image", first}, {"last_frame", "image", first}}},
		{"u08 audio", "minimax_h3_zm_u08", store.SourceMeta{Refs: []store.SourceRefItem{first, last}, Audio: &audio}, nil,
			[]providerReference{{"ref_image_0", "image", first}, {"ref_image_1", "image", last}, {"ref_audio_0", "audio", audio}}},
		{"u24 mapped audio", "minimax_h3_zm_u24", store.SourceMeta{Refs: []store.SourceRefItem{first}, Audio: &audio}, map[string]any{"audioField": "ref_audio_1"},
			[]providerReference{{"ref_image_0", "image", first}, {"ref_audio_1", "audio", audio}}},
		{"u30 unchanged", "minimax_h3_zm_u30", store.SourceMeta{Refs: []store.SourceRefItem{first, last}, Audio: &audio}, nil,
			[]providerReference{{"ref_image_0", "image", first}, {"ref_image_1", "image", last}, {"ref_audio_0", "audio", audio}}},
		{"u08 ordered three audio", "minimax_h3_zm_u08", store.SourceMeta{Refs: []store.SourceRefItem{first}, Audios: []store.SourceRefItem{audio, audio2, audio3}}, nil,
			[]providerReference{{"ref_image_0", "image", first}, {"ref_audio_0", "audio", audio}, {"ref_audio_1", "audio", audio2}, {"ref_audio_2", "audio", audio3}}},
		{"u24 canonical order supersedes legacy mapping", "minimax_h3_zm_u24", store.SourceMeta{Refs: []store.SourceRefItem{first}, Audios: []store.SourceRefItem{audio, audio2, audio3}}, map[string]any{"audioField": "ref_audio_1"},
			[]providerReference{{"ref_image_0", "image", first}, {"ref_audio_0", "audio", audio}, {"ref_audio_1", "audio", audio2}, {"ref_audio_2", "audio", audio3}}},
		{"u30 ordered three audio", "minimax_h3_zm_u30", store.SourceMeta{Refs: []store.SourceRefItem{first}, Audios: []store.SourceRefItem{audio, audio2, audio3}}, nil,
			[]providerReference{{"ref_image_0", "image", first}, {"ref_audio_0", "audio", audio}, {"ref_audio_1", "audio", audio2}, {"ref_audio_2", "audio", audio3}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := inlineReferenceFields(&store.ProviderTask{WorkflowCode: tc.workflow, SourceMeta: tc.meta, ParameterMapping: tc.mapping})
			if err != nil || !reflect.DeepEqual(got, tc.want) {
				t.Fatalf("reference fields got=%+v err=%v want=%+v", got, err, tc.want)
			}
		})
	}
	for _, workflow := range []string{"minimax_h3_lightx2v", "minimax_h3_zm_u08", "minimax_h3_zm_u24", "minimax_h3_zm_u30"} {
		fields, err := inlineReferenceFields(&store.ProviderTask{UpstreamWorkflowID: workflow, SourceRef: first.ID})
		if err != nil || fields[0].source != first {
			t.Fatalf("legacy source/workflow fallback lost for %s: fields=%+v err=%v", workflow, fields, err)
		}
	}
}

func TestInlineReferenceFieldsRejectsUnsupportedInputs(t *testing.T) {
	first := store.SourceRefItem{Type: "upload", ID: "first"}
	for _, task := range []*store.ProviderTask{
		{WorkflowCode: "unknown-workflow", SourceMeta: store.SourceMeta{First: &first}},
		{WorkflowCode: "minimax_h3_lightx2v_no_pic", SourceMeta: store.SourceMeta{First: &first}},
		{WorkflowCode: "minimax_h3_lightx2v"},
		{WorkflowCode: "minimax_h3_zm_u08"},
		{WorkflowCode: "minimax_h3_zm_u24", SourceMeta: store.SourceMeta{Refs: make([]store.SourceRefItem, 10)}},
		{WorkflowCode: "minimax_h3_lightx2v", SourceMeta: store.SourceMeta{First: &first, Audio: &first}},
		{WorkflowCode: "minimax_h3_zm_u30", SourceMeta: store.SourceMeta{First: &first, Audio: &first}, ParameterMapping: map[string]any{"audioField": "ref_audio_1"}},
		{WorkflowCode: "minimax_h3_zm_u08", SourceMeta: store.SourceMeta{Refs: []store.SourceRefItem{first}, Audios: []store.SourceRefItem{first, first, first, first}}},
		{WorkflowCode: "minimax_h3_zm_u08", SourceMeta: store.SourceMeta{Refs: []store.SourceRefItem{first}, Audio: &first, Audios: []store.SourceRefItem{first}}},
		{WorkflowCode: "minimax_h3_lightx2v", SourceMeta: store.SourceMeta{First: &first, Audios: []store.SourceRefItem{first}}},
	} {
		if _, err := inlineReferenceFields(task); err == nil {
			t.Fatalf("invalid reference contract accepted: %+v", task)
		}
	}
	if providerSupportsInlineReferences("unknown-workflow") || providerSupportsInlineReferences("minimax_h3_lightx2v_no_pic") {
		t.Fatal("unverified/text workflows must retain the existing URL path")
	}
}

func TestProviderInlineAudioPreservesBytesAndAcceptedMIME(t *testing.T) {
	for _, contentType := range []string{"audio/mpeg", "audio/wav", "audio/x-wav", "audio/wave", "audio/flac"} {
		t.Run(contentType, func(t *testing.T) {
			data := []byte("owned audio bytes")
			path := filepath.Join(t.TempDir(), "reference.audio")
			if err := os.WriteFile(path, data, 0o600); err != nil {
				t.Fatal(err)
			}
			url, size, err := inlineProviderReference(context.Background(), nil, path, contentType, "", "audio", int64(len(data)))
			if contentType == "audio/x-wav" || contentType == "audio/wave" {
				contentType = "audio/wav"
			}
			if err != nil || size != int64(len(data)) || url != "data:"+contentType+";base64,"+base64.StdEncoding.EncodeToString(data) {
				t.Fatalf("audio bytes or MIME changed: size=%d err=%v", size, err)
			}
		})
	}
}

func TestProviderInlineReferenceRejectsMissingEmptyAndInvalidMedia(t *testing.T) {
	path := filepath.Join(t.TempDir(), "empty.png")
	if err := os.WriteFile(path, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct{ path, mime, remote, kind string }{
		{path, "image/png", "", "image"},
		{path, "not a MIME type", "", "image"},
		{path, "image/gif", "", "image"},
		{path, "audio/mp4", "", "audio"},
		{"", "image/png", "http://127.0.0.1/private", "image"},
	} {
		if _, _, err := inlineProviderReference(context.Background(), nil, tc.path, tc.mime, tc.remote, tc.kind, 50<<20); err == nil {
			t.Fatalf("invalid media accepted: %+v", tc)
		}
	}
	if _, _, err := inlineProviderReference(context.Background(), nil, path, "image/png", "", "image", 0); err == nil {
		t.Fatal("exhausted aggregate media budget must fail")
	}
}
