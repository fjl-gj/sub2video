package worker

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/store"
)

func newWorkerIntegrationTask(t *testing.T, ctx context.Context, st *store.Store) (int64, *store.DirectTaskResult) {
	t.Helper()
	requestID := store.NewPublicID()
	user, err := st.CreateUserWithWallet(ctx, requestID+"@example.test", "unused", "worker", "worker", 100)
	if err != nil {
		t.Fatal(err)
	}
	created, err := st.CreateTaskDirect(ctx, user.ID, store.DirectTaskInput{
		DirectRouteRequest: store.DirectRouteRequest{
			ModeID: "mode_text_to_video", ModelID: "mdl_h3", DurationSeconds: 5,
			Resolution: "768P", AspectRatio: "16:9", SupplierTokenFallback: "isolated-fake-provider",
		},
		ClientRequestID: requestID, Prompt: "isolated worker test", Title: "isolated worker test",
	})
	if err != nil {
		t.Fatal(err)
	}
	var taskID int64
	if err := st.Pool.QueryRow(ctx, "SELECT id FROM generation_tasks WHERE public_id=$1", created.Task.ID).Scan(&taskID); err != nil {
		t.Fatal(err)
	}
	return taskID, created
}

func contendWorkerLease(t *testing.T, claim func() (bool, string, error)) string {
	t.Helper()
	type result struct {
		claimed bool
		token   string
		err     error
	}
	start := make(chan struct{})
	results := make(chan result, 8)
	for attempt := 0; attempt < cap(results); attempt++ {
		go func() {
			<-start
			claimed, token, err := claim()
			results <- result{claimed: claimed, token: token, err: err}
		}()
	}
	close(start)
	winners, winningToken := 0, ""
	for attempt := 0; attempt < cap(results); attempt++ {
		out := <-results
		if out.err != nil {
			t.Errorf("lease contender: %v", out.err)
		}
		if out.claimed {
			winners++
			winningToken = out.token
		} else if out.token != "" {
			t.Error("losing contender received a token")
		}
	}
	if winners != 1 || winningToken == "" {
		t.Fatalf("lease winners=%d tokenSet=%v", winners, winningToken != "")
	}
	return winningToken
}

func TestWorkerLeaseContentionIntegration(t *testing.T) {
	t.Run("dispatch recovery fences late submitters", func(t *testing.T) {
		ctx, st := openWorkerIntegrationStore(t)
		taskID, created := newWorkerIntegrationTask(t, ctx, st)
		claim := func() (bool, string, error) { return st.ClaimTaskForDispatchWithToken(ctx, taskID) }
		oldToken := contendWorkerLease(t, claim)
		if _, err := st.Pool.Exec(ctx, "UPDATE generation_tasks SET claim_expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", taskID); err != nil {
			t.Fatal(err)
		}
		newToken := contendWorkerLease(t, claim)
		if newToken == oldToken {
			t.Fatal("recovered dispatch reused its token")
		}
		if err := st.MarkTaskSubmitStarted(ctx, taskID, oldToken); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("stale submitter crossed the fence: %v", err)
		}
		if err := st.FailTaskUpstreamWithToken(ctx, taskID, "stale submitter", oldToken); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("stale submitter refunded task: %v", err)
		}
		if err := st.MarkTaskSubmitStarted(ctx, taskID, newToken); err != nil {
			t.Fatal(err)
		}
		if _, err := st.Pool.Exec(ctx, "UPDATE generation_tasks SET claim_expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", taskID); err != nil {
			t.Fatal(err)
		}
		if claimed, _, err := claim(); err != nil || claimed {
			t.Fatalf("started submission was reclaimed: claimed=%v err=%v", claimed, err)
		}
		for attempt := 0; attempt < 2; attempt++ {
			if err := st.RecoverExpiredProviderSubmissions(ctx); err != nil {
				t.Fatal(err)
			}
		}
		if err := st.MarkTaskSubmittedWithToken(ctx, taskID, "late-response", "RUNNING", newToken); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("late response overwrote recovered uncertainty: %v", err)
		}
		pending, err := st.ListPendingProviderTasks(ctx, 30)
		if err != nil || len(pending) != 0 {
			t.Fatalf("uncertain task remained executable: count=%d err=%v", len(pending), err)
		}
		var upstream string
		var uncertain bool
		var refunds, events int
		var balance float64
		if err := st.Pool.QueryRow(ctx, `SELECT upstream_status,submit_uncertain,
 (SELECT COUNT(*) FROM wallet_ledger WHERE type='task_refund'),
 (SELECT COUNT(*) FROM provider_task_events WHERE task_id=$1 AND event_type='submit_unknown'),
 (SELECT balance::float8 FROM wallets WHERE user_id=generation_tasks.user_id)
 FROM generation_tasks WHERE id=$1`, taskID).Scan(&upstream, &uncertain, &refunds, &events, &balance); err != nil {
			t.Fatal(err)
		}
		if upstream != "SUBMIT_UNKNOWN" || !uncertain || refunds != 0 || events != 1 || balance != created.Balance {
			t.Fatalf("uncertainty audit/billing mismatch: upstream=%s uncertain=%v refunds=%d events=%d balance=%v", upstream, uncertain, refunds, events, balance)
		}
	})
	t.Run("poll recovery fences stale completion and refund", func(t *testing.T) {
		ctx, st := openWorkerIntegrationStore(t)
		taskID, _ := newWorkerIntegrationTask(t, ctx, st)
		if _, err := st.Pool.Exec(ctx, "UPDATE generation_tasks SET status='running',upstream_task_id='isolated-task',upstream_status='RUNNING' WHERE id=$1", taskID); err != nil {
			t.Fatal(err)
		}
		claim := func() (bool, string, error) { return st.ClaimTaskForPollWithToken(ctx, taskID) }
		oldToken := contendWorkerLease(t, claim)
		if _, err := st.Pool.Exec(ctx, "UPDATE generation_tasks SET claim_expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", taskID); err != nil {
			t.Fatal(err)
		}
		newToken := contendWorkerLease(t, claim)
		if newToken == oldToken {
			t.Fatal("recovered poll reused its token")
		}
		if err := st.CompleteTaskUpstreamWithToken(ctx, taskID, "stale", "stale", 5, oldToken); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("stale poll completed task: %v", err)
		}
		if err := st.FailTaskUpstreamWithToken(ctx, taskID, "stale poll", oldToken); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("stale poll refunded task: %v", err)
		}
		for attempt := 0; attempt < 2; attempt++ {
			if err := st.FailTaskUpstreamWithToken(ctx, taskID, "对象存储测试超时", newToken); err != nil {
				t.Fatal(err)
			}
		}
		var balance float64
		var refunds int
		var orderStatus string
		if err := st.Pool.QueryRow(ctx, `SELECT balance::float8,
 (SELECT COUNT(*) FROM wallet_ledger WHERE type='task_refund'),
 (SELECT status FROM consumption_orders WHERE task_id=$1)
 FROM wallets WHERE user_id=(SELECT user_id FROM generation_tasks WHERE id=$1)`, taskID).Scan(&balance, &refunds, &orderStatus); err != nil {
			t.Fatal(err)
		}
		if balance != 100 || refunds != 1 || orderStatus != "refunded" {
			t.Fatalf("repeated terminal refund: balance=%v refunds=%d order=%s", balance, refunds, orderStatus)
		}
	})
}

type workerDeliveryFixture struct {
	server      *httptest.Server
	slowStarted chan struct{}
	releaseSlow func()
	active      atomic.Int32
	peak        atomic.Int32
	mu          sync.Mutex
	downloads   map[string]int
	writes      map[string]int
}

func newWorkerDeliveryFixture(t *testing.T) *workerDeliveryFixture {
	t.Helper()
	release := make(chan struct{})
	payload := bytes.Repeat([]byte{0x76}, 64<<10)
	fixture := &workerDeliveryFixture{
		slowStarted: make(chan struct{}), releaseSlow: sync.OnceFunc(func() { close(release) }),
		downloads: make(map[string]int), writes: make(map[string]int),
	}
	signalStarted := sync.OnceFunc(func() { close(fixture.slowStarted) })
	fixture.server = httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		path := strings.TrimRight(request.URL.Path, "/")
		if request.Method == http.MethodGet && strings.HasPrefix(path, "/media/") {
			current := fixture.active.Add(1)
			defer fixture.active.Add(-1)
			for peak := fixture.peak.Load(); current > peak; peak = fixture.peak.Load() {
				if fixture.peak.CompareAndSwap(peak, current) {
					break
				}
			}
			fixture.mu.Lock()
			fixture.downloads[path]++
			fixture.mu.Unlock()
			writer.Header().Set("Content-Type", "video/mp4")
			writer.Header().Set("Content-Length", strconv.Itoa(len(payload)))
			if path == "/media/0" {
				_, _ = writer.Write(payload[:512])
				writer.(http.Flusher).Flush()
				signalStarted()
				select {
				case <-release:
				case <-request.Context().Done():
					return
				}
				_, _ = writer.Write(payload[512:])
			} else {
				timer := time.NewTimer(25 * time.Millisecond)
				defer timer.Stop()
				select {
				case <-timer.C:
				case <-request.Context().Done():
					return
				}
				_, _ = writer.Write(payload)
			}
			return
		}
		if request.Method == http.MethodHead && path == "/worker-test" {
			writer.WriteHeader(http.StatusOK)
			return
		}
		if request.Method == http.MethodGet && path == "/worker-test" && request.URL.Query().Has("location") {
			writer.Header().Set("Content-Type", "application/xml")
			_, _ = io.WriteString(writer, `<LocationConstraint xmlns="http://s3.amazonaws.com/doc/2006-03-01/">us-east-1</LocationConstraint>`)
			return
		}
		if request.Method == http.MethodPut && strings.HasPrefix(path, "/worker-test/results/") {
			var reader io.Reader = request.Body
			if strings.HasPrefix(request.Header.Get("X-Amz-Content-Sha256"), "STREAMING-") {
				reader = httputil.NewChunkedReader(reader)
			}
			body, err := io.ReadAll(reader)
			if err != nil || !bytes.Equal(body, payload) {
				t.Errorf("persisted media mismatch: bytes=%d err=%v", len(body), err)
				writer.WriteHeader(http.StatusBadRequest)
				return
			}
			fixture.mu.Lock()
			fixture.writes[path]++
			fixture.mu.Unlock()
			writer.Header().Set("ETag", `"isolated-test-etag"`)
			writer.WriteHeader(http.StatusOK)
			return
		}
		t.Errorf("unexpected isolated HTTP request: %s %s", request.Method, request.URL.RequestURI())
		writer.WriteHeader(http.StatusBadRequest)
	}))
	t.Cleanup(fixture.server.Close)
	t.Cleanup(fixture.releaseSlow)
	return fixture
}

func waitWorkerCondition(t *testing.T, ctx context.Context, condition func() bool) {
	t.Helper()
	timeout := time.NewTimer(15 * time.Second)
	defer timeout.Stop()
	ticker := time.NewTicker(20 * time.Millisecond)
	defer ticker.Stop()
	for !condition() {
		select {
		case <-ticker.C:
		case <-timeout.C:
			t.Fatal("isolated worker did not make progress")
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
}

func configureWorkerDelivery(t *testing.T, ctx context.Context, st *store.Store, fixture *workerDeliveryFixture) {
	t.Helper()
	if err := st.SetSettings(ctx, map[string]string{
		"storage_provider": "minio", "minio_endpoint": fixture.server.URL,
		"minio_access_key": "isolated-test", "minio_secret_key": "isolated-test-secret",
		"minio_bucket": "worker-test", "minio_use_ssl": "false",
	}); err != nil {
		t.Fatal(err)
	}
}

func TestWorkerSlowDeliveryLoadIntegration(t *testing.T) {
	for _, scenario := range []struct{ workers, concurrency int }{{1, 1}, {1, 2}, {1, 4}, {1, 8}, {2, 2}} {
		t.Run(fmt.Sprintf("workers_%d_concurrency_%d", scenario.workers, scenario.concurrency), func(t *testing.T) {
			ctx, st := openWorkerIntegrationStore(t)
			fixture := newWorkerDeliveryFixture(t)
			configureWorkerDelivery(t, ctx, st, fixture)
			const taskCount = 34
			var slowID int64
			for index := 0; index < taskCount; index++ {
				taskID, _ := newWorkerIntegrationTask(t, ctx, st)
				if index == 0 {
					slowID = taskID
				}
				if _, err := st.Pool.Exec(ctx, `UPDATE generation_tasks SET status='running',upstream_task_id=$2,
 upstream_status='WAITING_STORAGE',result_url=$3,next_poll_at=NULL WHERE id=$1`, taskID,
					fmt.Sprintf("isolated-%d", index), fmt.Sprintf("%s/media/%d", fixture.server.URL, index)); err != nil {
					t.Fatal(err)
				}
			}
			completed := func() int {
				var count int
				if err := st.Pool.QueryRow(ctx, "SELECT COUNT(*) FROM generation_tasks WHERE status='completed'").Scan(&count); err != nil {
					t.Fatal(err)
				}
				return count
			}
			workerCtx, cancel := context.WithCancel(ctx)
			workers := make([]<-chan struct{}, scenario.workers)
			started := time.Now()
			for index := range workers {
				workers[index] = Start(workerCtx, st, config.Config{ProviderWorkerConcurrency: scenario.concurrency}, 20*time.Millisecond)
			}
			stop := func() {
				cancel()
				for _, done := range workers {
					awaitQueueStop(t, done)
				}
			}
			t.Cleanup(stop)
			select {
			case <-fixture.slowStarted:
			case <-time.After(5 * time.Second):
				t.Fatal("slow download did not start")
			}
			var fastElapsed time.Duration
			if scenario.concurrency == 1 {
				select {
				case <-time.After(150 * time.Millisecond):
				case <-ctx.Done():
					t.Fatal(ctx.Err())
				}
				if count := completed(); count != 0 {
					t.Fatalf("serial control bypassed its only occupied slot: %d", count)
				}
			} else {
				waitWorkerCondition(t, ctx, func() bool { return completed() == taskCount-1 })
				fastElapsed = time.Since(started)
			}
			var leased bool
			if err := st.Pool.QueryRow(ctx, "SELECT status='running' AND claim_expires_at>NOW() FROM generation_tasks WHERE id=$1", slowID).Scan(&leased); err != nil || !leased {
				t.Fatalf("slow download lost its live lease: leased=%v err=%v", leased, err)
			}
			if claimed, _, err := st.ClaimTaskForPollWithToken(ctx, slowID); err != nil || claimed {
				t.Fatalf("slow download was claimed twice: claimed=%v err=%v", claimed, err)
			}
			released := time.Now()
			fixture.releaseSlow()
			waitWorkerCondition(t, ctx, func() bool { return completed() == taskCount })
			if scenario.concurrency == 1 {
				fastElapsed = time.Since(released)
			}
			stop()
			peak := fixture.peak.Load()
			if peak > int32(scenario.workers*scenario.concurrency) || peak < int32(minInt(2, scenario.concurrency)) || fixture.active.Load() != 0 {
				t.Fatalf("download bound/drain mismatch: peak=%d active=%d", peak, fixture.active.Load())
			}
			fixture.mu.Lock()
			defer fixture.mu.Unlock()
			if len(fixture.downloads) != taskCount || len(fixture.writes) != taskCount {
				t.Fatalf("missing delivery: downloads=%d objects=%d", len(fixture.downloads), len(fixture.writes))
			}
			for path, count := range fixture.downloads {
				if count != 1 {
					t.Errorf("duplicate download: path=%s count=%d", path, count)
				}
			}
			for path, count := range fixture.writes {
				if count != 1 {
					t.Errorf("duplicate object: path=%s count=%d", path, count)
				}
			}
			var badTasks, charges, refunds, orders, badBalances int
			if err := st.Pool.QueryRow(ctx, `SELECT
 (SELECT COUNT(*) FROM generation_tasks task WHERE result_oss_url='' OR
   (SELECT COUNT(*) FROM provider_task_events WHERE task_id=task.id AND event_type='completed')<>1),
 (SELECT COUNT(*) FROM wallet_ledger WHERE type='task_charge'),
 (SELECT COUNT(*) FROM wallet_ledger WHERE type='task_refund'),
 (SELECT COUNT(*) FROM consumption_orders WHERE status='paid'),
 (SELECT COUNT(*) FROM wallets wallet WHERE balance<>100-(SELECT SUM(cost) FROM generation_tasks WHERE user_id=wallet.user_id))`).Scan(&badTasks, &charges, &refunds, &orders, &badBalances); err != nil {
				t.Fatal(err)
			}
			if badTasks != 0 || charges != taskCount || refunds != 0 || orders != taskCount || badBalances != 0 {
				t.Fatalf("delivery audit/billing mismatch: badTasks=%d charges=%d refunds=%d orders=%d badBalances=%d", badTasks, charges, refunds, orders, badBalances)
			}
			t.Logf("controlled load: workers=%d concurrency=%d tasks=%d fastTasks=33 fastElapsed=%s peakDownloads=%d poolMax=%d poolWaits=%d", scenario.workers, scenario.concurrency, taskCount, fastElapsed.Round(time.Millisecond), peak, st.Pool.Stat().MaxConns(), st.Pool.Stat().EmptyAcquireCount())
		})
	}
}

func TestWorkerPollDeadlineIntegration(t *testing.T) {
	if os.Getenv("SUB2VIDEO_RUN_SLOW_INTEGRATION") != "1" {
		t.Skip("set SUB2VIDEO_RUN_SLOW_INTEGRATION=1 for the 100-second lease deadline test")
	}
	ctx, st := openWorkerIntegrationStore(t)
	fixture := newWorkerDeliveryFixture(t)
	configureWorkerDelivery(t, ctx, st, fixture)
	var queries atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if request.Method != http.MethodGet {
			t.Errorf("unexpected supplier method: %s", request.Method)
			writer.WriteHeader(http.StatusBadRequest)
			return
		}
		queries.Add(1)
		timer := time.NewTimer(50 * time.Second)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-request.Context().Done():
			return
		}
		_, _ = fmt.Fprintf(writer, `{"code":"Success","data":{"task_id":"deadline-test","status":"SUCCESS","results":[{"url":%q}]}}`, fixture.server.URL+"/media/0")
	}))
	t.Cleanup(provider.Close)
	if _, err := st.Pool.Exec(ctx, "UPDATE suppliers SET base_url=$1,token_encrypted='' WHERE code='autodl'", provider.URL); err != nil {
		t.Fatal(err)
	}
	taskID, created := newWorkerIntegrationTask(t, ctx, st)
	if _, err := st.Pool.Exec(ctx, "UPDATE generation_tasks SET status='running',upstream_task_id='deadline-test',upstream_status='RUNNING' WHERE id=$1", taskID); err != nil {
		t.Fatal(err)
	}
	workerCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	result := make(chan error, 1)
	runner := Runner{Store: st, Cfg: config.Config{AutoDLToken: "isolated-fake-provider", AutoDLBaseURL: provider.URL}}
	started := time.Now()
	go func() {
		defer close(done)
		result <- runner.Tick(workerCtx)
	}()
	t.Cleanup(func() { cancel(); awaitQueueStop(t, done) })
	select {
	case <-fixture.slowStarted:
	case <-time.After(65 * time.Second):
		t.Fatal("slow supplier did not reach delivery")
	}
	if claimed, _, err := st.ClaimTaskForPollWithToken(ctx, taskID); err != nil || claimed {
		t.Fatalf("live slow poll was reclaimed: claimed=%v err=%v", claimed, err)
	}
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(60 * time.Second):
		t.Fatal("poll and delivery exceeded their shared lease budget")
	}
	elapsed := time.Since(started)
	if elapsed < 95*time.Second || elapsed > 110*time.Second {
		t.Fatalf("unexpected operation deadline: %s", elapsed)
	}
	var status string
	var leased bool
	var attempts, refunds, errorsRecorded int
	var balance float64
	if err := st.Pool.QueryRow(ctx, `SELECT status,COALESCE(claim_expires_at>NOW(),FALSE),poll_attempts,
 (SELECT COUNT(*) FROM wallet_ledger WHERE type='task_refund'),
 (SELECT COUNT(*) FROM provider_task_events WHERE task_id=$1 AND event_type='poll_error'),
 (SELECT balance::float8 FROM wallets WHERE user_id=generation_tasks.user_id)
 FROM generation_tasks WHERE id=$1`, taskID).Scan(&status, &leased, &attempts, &refunds, &errorsRecorded, &balance); err != nil {
		t.Fatal(err)
	}
	if status != "running" || leased || attempts != 1 || refunds != 0 || errorsRecorded != 1 || balance != created.Balance {
		t.Fatalf("deadline recovery mismatch: status=%s leased=%v attempts=%d refunds=%d errors=%d balance=%v", status, leased, attempts, refunds, errorsRecorded, balance)
	}
	waitWorkerCondition(t, ctx, func() bool { return fixture.active.Load() == 0 })
	fixture.mu.Lock()
	defer fixture.mu.Unlock()
	if queries.Load() != 1 || fixture.downloads["/media/0"] != 1 || len(fixture.writes) != 0 {
		t.Fatalf("timed-out delivery was duplicated or stored: queries=%d downloads=%v objects=%d", queries.Load(), fixture.downloads, len(fixture.writes))
	}
	t.Logf("shared poll/delivery deadline: elapsed=%s supplierDelay=50s lease=120s attempts=%d refunds=%d", elapsed.Round(time.Millisecond), attempts, refunds)
}
