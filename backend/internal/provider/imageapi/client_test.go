package imageapi

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 1))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}
func TestImageAPIUsesOneSynchronousGenerationAndActualOutputDimensions(t *testing.T) {
	data := testPNG(t)
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/v1/images/generations" || r.Header.Get("Authorization") != "Bearer fixture-only" {
			t.Errorf("unexpected request path/header")
		}
		var req map[string]any
		if json.NewDecoder(r.Body).Decode(&req) != nil {
			t.Fatal("bad JSON")
		}
		if req["n"] != float64(1) || req["size"] != "1024x1024" || req["output_format"] != "png" {
			t.Errorf("bad generation parameters: %v", req)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"generation_id": "gen-fixture", "data": []any{map[string]any{"b64_json": base64.StdEncoding.EncodeToString(data)}}, "usage": map[string]any{"input_tokens": 10, "output_tokens": 25, "total_tokens": 35, "untrusted_extra": "discard me"}})
	}))
	defer server.Close()
	result, err := New(server.URL+"/v1", "fixture-only").Generate(context.Background(), Request{Model: "gpt-image-2.6-flare", Prompt: "fixture", Size: "1024x1024", Quality: "low"})
	if err != nil {
		t.Fatal(err)
	}
	if calls != 1 || result.Width != 2 || result.Height != 1 || result.MimeType != "image/png" || result.RequestID != "gen-fixture" || !bytes.Equal(result.Data, data) || strings.Contains(string(result.Usage), "untrusted_extra") {
		t.Fatalf("incorrect normalized result: %+v calls=%d", result, calls)
	}
}
func TestImageAPIReferenceEditMultipartAndNoCredentialRedirect(t *testing.T) {
	data := testPNG(t)
	calls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/v1/images/edits" {
			t.Errorf("bad path")
		}
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Fatal(err)
		}
		files := r.MultipartForm.File["image[]"]
		if len(files) != 1 || files[0].Header.Get("Content-Type") != "image/png" || r.FormValue("n") != "1" {
			t.Errorf("multipart format mismatch")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]any{"b64_json": base64.StdEncoding.EncodeToString(data)}}})
	}))
	defer server.Close()
	_, err := New(server.URL+"/v1", "fixture-only").Generate(context.Background(), Request{Model: "model", Prompt: "edit", Size: "1024x1024", Quality: "low", References: []Source{{Data: data, MimeType: "image/png"}}})
	if err != nil || calls != 1 {
		t.Fatalf("edit: err=%v calls=%d", err, calls)
	}
	redirectCalls := 0
	target := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { redirectCalls++; w.WriteHeader(200) }))
	defer target.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { http.Redirect(w, r, target.URL, 302) }))
	defer redirect.Close()
	_, err = New(redirect.URL, "must-not-leak").Generate(context.Background(), Request{Model: "model", Prompt: "fixture", Size: "1024x1024", Quality: "low"})
	if err == nil || redirectCalls != 0 {
		t.Fatal("provider credentials followed a redirect")
	}
}
func TestImageAPINeverRetriesAmbiguousOrRejectedRequests(t *testing.T) {
	for _, status := range []int{400, 401, 429, 500, 503} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			calls := 0
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				calls++
				w.WriteHeader(status)
				_, _ = w.Write([]byte(`{"error":"do not echo this bearer secret"}`))
			}))
			defer server.Close()
			_, err := New(server.URL, "fixture-only").Generate(context.Background(), Request{Model: "model", Prompt: "fixture", Size: "1024x1024", Quality: "low"})
			var call *CallError
			if !errors.As(err, &call) || calls != 1 || call.Uncertain != (status >= 500) || strings.Contains(err.Error(), "secret") {
				t.Fatalf("incorrect failure classification: %v calls=%d", err, calls)
			}
		})
	}
}
func TestImageAPIRejectsMalformedSuccessWithoutResubmission(t *testing.T) {
	calls := 0
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { calls++; _, _ = w.Write([]byte(`{"data":[]}`)) }))
	defer s.Close()
	_, err := New(s.URL, "fixture").Generate(context.Background(), Request{Model: "model", Prompt: "fixture", Size: "1024x1024", Quality: "low"})
	var ce *CallError
	if !errors.As(err, &ce) || !ce.Uncertain || calls != 1 {
		t.Fatal("malformed success must require reconciliation")
	}
}

func TestReferenceMIMEUsesBytesAndRejectsDisguisedFiles(t *testing.T) {
	picture := testPNG(t)
	mime, err := ReferenceMIME(picture)
	if err != nil || mime != "image/png" {
		t.Fatalf("actual PNG not detected: %s %v", mime, err)
	}
	for _, data := range [][]byte{[]byte("not an image despite its png filename"), []byte("\x89PNG\r\n\x1a\ntruncated")} {
		if _, err = ReferenceMIME(data); err == nil {
			t.Fatal("invalid reference accepted")
		}
	}
}

func TestImageAPITruncatedPNGSuccessRequiresReconciliation(t *testing.T) {
	truncated := testPNG(t)[:33]
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{"data": []any{map[string]any{"b64_json": base64.StdEncoding.EncodeToString(truncated)}}})
	}))
	defer server.Close()
	_, err := New(server.URL, "fixture").Generate(context.Background(), Request{Model: "model", Prompt: "fixture", Size: "1024x1024", Quality: "low"})
	var call *CallError
	if !errors.As(err, &call) || !call.Uncertain {
		t.Fatal("header-only PNG was treated as a delivered image")
	}
}
