package video

import (
	"context"
	"errors"
	"testing"
)

type stubAdapter struct {
	code string
}

func (s stubAdapter) Code() string                      { return s.code }
func (s stubAdapter) SupportsExecutionType(string) bool { return true }
func (s stubAdapter) Submit(context.Context, Credentials, string, string, string, map[string]any) (*SubmitResult, error) {
	return &SubmitResult{TaskID: "stub-1", Status: "QUEUED"}, nil
}
func (s stubAdapter) Query(context.Context, Credentials, string, string) (*QueryResult, error) {
	return &QueryResult{TaskID: "stub-1", Status: "SUCCESS"}, nil
}

func TestRegistryLookupAndNilSafety(t *testing.T) {
	var nilReg *Registry
	if _, ok := nilReg.Get("missing"); ok {
		t.Fatal("nil registry must report not found")
	}

	reg := NewRegistry(stubAdapter{code: "volc_seedance_v1"})
	got, ok := reg.Get("volc_seedance_v1")
	if !ok || got.Code() != "volc_seedance_v1" {
		t.Fatalf("expected registered adapter, got %v (ok=%v)", got, ok)
	}
	if _, ok := reg.Get("unknown"); ok {
		t.Fatal("unexpected hit for unregistered adapter")
	}
}

func TestIsSubmitUncertainSemantics(t *testing.T) {
	if IsSubmitUncertain(nil) {
		t.Fatal("nil error must not be uncertain")
	}
	if IsSubmitUncertain(&SubmitError{Err: errors.New("bad param"), Uncertain: false}) {
		t.Fatal("explicit definite SubmitError must not be uncertain")
	}
	if !IsSubmitUncertain(&SubmitError{Err: errors.New("timeout"), Uncertain: true}) {
		t.Fatal("explicit uncertain SubmitError must be uncertain")
	}
	if !IsSubmitUncertain(errors.New("unwrapped io error")) {
		t.Fatal("unknown error must conservatively default to uncertain")
	}
}
