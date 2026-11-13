package autodl

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/iotest"
)

func TestClientRejectsUnverifiedAPIExecutionAndPollsWorkflow(t *testing.T) {
	seen := make(chan string, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen <- r.URL.Path
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"code":"Success","data":{"task_id":"task-1","status":"RUNNING","results":[]}}`))
	}))
	defer server.Close()

	client := New(server.URL, "token", "Authorization")
	ctx := context.Background()
	if _, err := client.QueryAPI(ctx, "task-api"); !errors.Is(err, ErrAPIExecutionUnsupported) {
		t.Fatalf("query api should be explicitly unsupported, got %v", err)
	}
	if _, err := client.Query(ctx, "task-workflow"); err != nil {
		t.Fatalf("query workflow: %v", err)
	}

	if got := <-seen; got != "/api/v1/comfyui/comfyui_workflow/result/task-workflow" {
		t.Fatalf("unexpected workflow poll endpoint: %s", got)
	}
}

func TestSubmitClassifiesDefiniteAndUncertainFailures(t *testing.T) {
	tests := []struct {
		name      string
		status    int
		body      string
		uncertain bool
		requestID string
	}{
		{name: "observed validation rejection", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","msg":"参数 prompt 中引用了 <Audio 7>，但本工作流最多支持 3 个音频","data":null}`},
		{name: "observed validation rejection without data", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong"}`},
		{name: "observed validation rejection with empty data", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{}}`},
		{name: "observed validation rejection with null and blank fields", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","task_id":null,"id":"","status":" ","state":"\t","data":{"task_id":" ","id":null,"status":"\n","state":""}}`},
		{name: "task ID overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"task_id":"accepted-2"}}`, uncertain: true, requestID: "accepted-2"},
		{name: "alternate ID overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"id":"accepted-2"}}`, uncertain: true},
		{name: "numeric task ID is not absent", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"task_id":123}}`, uncertain: true},
		{name: "false task ID is not absent", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"task_id":false}}`, uncertain: true},
		{name: "array ID is not absent", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"id":[]}}`, uncertain: true},
		{name: "object ID is not absent", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"id":{}}}`, uncertain: true},
		{name: "task status overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"status":"RUNNING"}}`, uncertain: true},
		{name: "task state overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"state":"QUEUED"}}`, uncertain: true},
		{name: "unexpected status type remains uncertain", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"status":0}}`, uncertain: true},
		{name: "unexpected state type remains uncertain", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":{"state":false}}`, uncertain: true},
		{name: "top level task ID overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","task_id":"accepted-3"}`, uncertain: true},
		{name: "top level alternate ID overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","id":123}`, uncertain: true},
		{name: "top level status overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","status":"RUNNING"}`, uncertain: true},
		{name: "top level state overrides rejection code", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","state":[]}`, uncertain: true},
		{name: "validation code on unverified bad request", status: http.StatusBadRequest, body: `{"code":"RequestParameterIsWrong"}`, uncertain: true},
		{name: "validation code on timeout", status: http.StatusRequestTimeout, body: `{"code":"RequestParameterIsWrong"}`, uncertain: true},
		{name: "validation code on conflict", status: http.StatusConflict, body: `{"code":"RequestParameterIsWrong"}`, uncertain: true},
		{name: "validation code on server error", status: http.StatusInternalServerError, body: `{"code":"RequestParameterIsWrong"}`, uncertain: true},
		{name: "validation code on gateway error", status: http.StatusBadGateway, body: `{"code":"RequestParameterIsWrong"}`, uncertain: true},
		{name: "validation code on unverified successful status", status: http.StatusCreated, body: `{"code":"RequestParameterIsWrong"}`, uncertain: true},
		{name: "validation code is exact", status: http.StatusOK, body: `{"code":"requestparameteriswrong"}`, uncertain: true},
		{name: "validation message does not classify another code", status: http.StatusOK, body: `{"code":"Error","msg":"参数 prompt 中引用了 <Audio 7>，但本工作流最多支持 3 个音频"}`, uncertain: true},
		{name: "validation message does not replace absent code", status: http.StatusOK, body: `{"msg":"参数 prompt 中引用了 <Audio 7>，但本工作流最多支持 3 个音频"}`, uncertain: true},
		{name: "malformed validation data remains uncertain", status: http.StatusOK, body: `{"code":"RequestParameterIsWrong","data":[]}`, uncertain: true},
		{name: "unverified client rejection", status: http.StatusBadRequest, body: `{"code":"InvalidParameter","msg":"bad prompt"}`, uncertain: true},
		{name: "upstream timeout after acceptance", status: http.StatusRequestTimeout, body: `{"code":"Timeout"}`, uncertain: true},
		{name: "conflict could be accepted duplicate", status: http.StatusConflict, body: `{"code":"Conflict","data":{"task_id":"accepted-1"}}`, uncertain: true, requestID: "accepted-1"},
		{name: "unverified business rejection", status: http.StatusOK, body: `{"code":"Error","msg":"error"}`, uncertain: true},
		{name: "provider outage", status: http.StatusBadGateway, body: `{"code":"Unavailable","msg":"retry"}`, uncertain: true},
		{name: "success without accepted task ID", status: http.StatusOK, body: `{"code":"Success","data":{"status":"RUNNING"}}`, uncertain: true},
		{name: "malformed success", status: http.StatusOK, body: `not-json`, uncertain: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				w.WriteHeader(tt.status)
				_, _ = w.Write([]byte(tt.body))
			}))
			defer server.Close()

			_, err := New(server.URL, "token", "Authorization").Submit(context.Background(), "workflow", map[string]any{"prompt": "test"})
			if err == nil || IsSubmitUncertain(err) != tt.uncertain {
				t.Fatalf("uncertainty=%v want %v, err=%v", IsSubmitUncertain(err), tt.uncertain, err)
			}
			var submitErr *SubmitError
			if !errors.As(err, &submitErr) || submitErr.ProviderRequestID != tt.requestID {
				t.Fatalf("provider request identity lost: err=%v want %q", err, tt.requestID)
			}
		})
	}
}

func TestSubmitAcceptedResponseKeepsIdentityAndState(t *testing.T) {
	for _, field := range []string{"status", "state"} {
		t.Run(field, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				_, _ = w.Write([]byte(`{"code":"Success","data":{"task_id":"accepted-task","` + field + `":"RUNNING","created_at":"2026-11-13T15:33:00Z"}}`))
			}))
			defer server.Close()
			result, err := New(server.URL, "token", "Authorization").Submit(context.Background(), "workflow", map[string]any{"prompt": "test"})
			if err != nil || result == nil || result.TaskID != "accepted-task" || result.Status != "RUNNING" || result.CreatedAt != "2026-11-13T15:33:00Z" || result.Raw["task_id"] != "accepted-task" {
				t.Fatalf("accepted response changed: result=%+v err=%v", result, err)
			}
		})
	}
}

type submitTestTransport func(*http.Request) (*http.Response, error)

func (transport submitTestTransport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestSubmitTransportAndBodyFailuresRemainUncertain(t *testing.T) {
	for _, failure := range []string{"transport", "response body"} {
		t.Run(failure, func(t *testing.T) {
			client := New("http://provider.test", "token", "Authorization")
			client.HTTP.Transport = submitTestTransport(func(request *http.Request) (*http.Response, error) {
				if failure == "transport" {
					return nil, errors.New("injected transport error")
				}
				return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(iotest.ErrReader(io.ErrUnexpectedEOF)), Request: request}, nil
			})
			_, err := client.Submit(context.Background(), "workflow", map[string]any{"prompt": "test"})
			if err == nil || !IsSubmitUncertain(err) {
				t.Fatalf("network or body failure classified as definite: %v", err)
			}
		})
	}
}

func TestSubmitLocalFailuresAreDefiniteAndDoNotSend(t *testing.T) {
	called := false
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { called = true }))
	defer server.Close()
	for _, body := range []map[string]any{{"unsupported": make(chan int)}} {
		_, err := New(server.URL, "token", "Authorization").Submit(context.Background(), "workflow", body)
		if err == nil || IsSubmitUncertain(err) {
			t.Fatalf("local encode failure must be definite: %v", err)
		}
	}
	_, err := New(server.URL, "", "Authorization").Submit(context.Background(), "workflow", nil)
	if err == nil || IsSubmitUncertain(err) || called {
		t.Fatalf("local validation sent request or uncertain: called=%v err=%v", called, err)
	}
}
