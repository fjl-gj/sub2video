package video

import (
	"context"
	"errors"
	"sync"
)

// Credentials holds resolved runtime connection details for a supplier call.
type Credentials struct {
	BaseURL    string
	Token      string
	AuthHeader string
}

// SubmitResult captures an accepted upstream video task submission.
type SubmitResult struct {
	TaskID    string
	Status    string
	CreatedAt string
	Raw       map[string]any
}

// ResultItem represents one media artifact returned by an upstream task query.
type ResultItem struct {
	URL      string
	Type     string
	FileType string
}

// QueryResult captures the current status and outputs of an upstream video task.
type QueryResult struct {
	TaskID    string
	Status    string
	Duration  int
	StartedAt string
	Results   []ResultItem
	Raw       map[string]any
}

// SubmitError records whether a provider submission may have crossed the
// upstream boundary. Uncertain errors must be reconciled instead of refunded.
type SubmitError struct {
	Err               error
	Uncertain         bool
	ProviderRequestID string
}

func (e *SubmitError) Error() string { return e.Err.Error() }
func (e *SubmitError) Unwrap() error { return e.Err }

// IsSubmitUncertain reports whether err might represent an accepted upstream
// call. Unknown error types conservatively default to true.
func IsSubmitUncertain(err error) bool {
	if err == nil {
		return false
	}
	var submitErr *SubmitError
	if errors.As(err, &submitErr) {
		return submitErr.Uncertain
	}
	return true
}

// Adapter abstracts a concrete upstream video generation provider protocol.
type Adapter interface {
	Code() string
	SupportsExecutionType(executionType string) bool
	Submit(ctx context.Context, creds Credentials, executionType, target, apiVersion string, body map[string]any) (*SubmitResult, error)
	Query(ctx context.Context, creds Credentials, executionType, upstreamTaskID string) (*QueryResult, error)
}

// Registry maps adapter codes (e.g. "autodl_h3_v1") to Adapter implementations.
type Registry struct {
	mu       sync.RWMutex
	adapters map[string]Adapter
}

func NewRegistry(adapters ...Adapter) *Registry {
	reg := &Registry{adapters: make(map[string]Adapter, len(adapters))}
	for _, a := range adapters {
		reg.Register(a)
	}
	return reg
}

func (r *Registry) Register(adapter Adapter) {
	if adapter == nil || adapter.Code() == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.adapters == nil {
		r.adapters = make(map[string]Adapter)
	}
	r.adapters[adapter.Code()] = adapter
}

func (r *Registry) Get(code string) (Adapter, bool) {
	if r == nil {
		return nil, false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	a, ok := r.adapters[code]
	return a, ok
}
