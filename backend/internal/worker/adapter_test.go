package worker

import (
	"context"
	"testing"

	"github.com/sbu2video/backend/internal/provider/autodl"
	"github.com/sbu2video/backend/internal/provider/video"
)

type fakeVideoAdapter struct {
	code string
}

func (f fakeVideoAdapter) Code() string { return f.code }
func (f fakeVideoAdapter) SupportsExecutionType(executionType string) bool {
	return executionType == "api" || executionType == "workflow"
}
func (f fakeVideoAdapter) Submit(context.Context, video.Credentials, string, string, string, map[string]any) (*video.SubmitResult, error) {
	return &video.SubmitResult{TaskID: "fake-1", Status: "QUEUED"}, nil
}
func (f fakeVideoAdapter) Query(context.Context, video.Credentials, string, string) (*video.QueryResult, error) {
	return &video.QueryResult{TaskID: "fake-1", Status: "SUCCESS"}, nil
}

func TestRunnerAdapterResolutionAndExtensibility(t *testing.T) {
	defaultRunner := &Runner{}
	adapter, err := defaultRunner.resolveAdapter(autodl.H3AdapterCode, false)
	if err != nil || adapter.Code() != autodl.H3AdapterCode {
		t.Fatalf("expected default autodl adapter, got %v, err=%v", adapter, err)
	}
	if !adapter.SupportsExecutionType("workflow") || adapter.SupportsExecutionType("api") {
		t.Fatalf("unexpected autodl execution type capabilities")
	}
	if _, err := defaultRunner.resolveAdapter("unknown_adapter", false); err == nil {
		t.Fatalf("expected error for unknown adapter")
	}
	fallback, err := defaultRunner.resolveAdapter("", true)
	if err != nil || fallback.Code() != autodl.H3AdapterCode {
		t.Fatalf("expected legacy empty adapter code to fall back to autodl during poll, got %v, err=%v", fallback, err)
	}

	customRunner := &Runner{
		Adapters: video.NewRegistry(autodl.NewH3Adapter(), fakeVideoAdapter{code: "volc_seedance_v1"}),
	}
	custom, err := customRunner.resolveAdapter("volc_seedance_v1", false)
	if err != nil || custom.Code() != "volc_seedance_v1" || !custom.SupportsExecutionType("api") {
		t.Fatalf("expected custom registered adapter to resolve with api support, got %v, err=%v", custom, err)
	}
}
