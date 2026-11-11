package worker

import (
	"context"
	"crypto/sha256"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	minioclient "github.com/minio/minio-go/v7"
	"github.com/minio/minio-go/v7/pkg/credentials"
	"github.com/sbu2video/backend/internal/config"
	miniostorage "github.com/sbu2video/backend/internal/storage/minio"
	"github.com/sbu2video/backend/internal/store"
)

type targetBandwidth struct {
	mu       sync.Mutex
	next     time.Time
	bytesSec int64
}

func (bandwidth *targetBandwidth) wait(ctx context.Context, count int) error {
	if bandwidth.bytesSec == 0 {
		return ctx.Err()
	}
	bandwidth.mu.Lock()
	now := time.Now()
	if bandwidth.next.Before(now) {
		bandwidth.next = now
	}
	bandwidth.next = bandwidth.next.Add(time.Duration(int64(count) * int64(time.Second) / bandwidth.bytesSec))
	delay := time.Until(bandwidth.next)
	bandwidth.mu.Unlock()
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-timer.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func targetRSS() (int64, error) {
	status, err := os.ReadFile("/proc/self/status")
	if err != nil {
		return 0, err
	}
	for _, line := range strings.Split(string(status), "\n") {
		if strings.HasPrefix(line, "VmRSS:") {
			fields := strings.Fields(line)
			if len(fields) < 2 {
				break
			}
			kib, err := strconv.ParseInt(fields[1], 10, 64)
			return kib * 1024, err
		}
	}
	return 0, fmt.Errorf("VmRSS unavailable")
}

func targetBusinessSnapshot(t *testing.T, ctx context.Context, pool *pgxpool.Pool) string {
	t.Helper()
	var snapshot string
	if err := pool.QueryRow(ctx, `SELECT json_build_array(
 (SELECT COUNT(*) FROM generation_tasks),
 (SELECT COUNT(*) FROM consumption_orders),
 (SELECT COUNT(*) FROM wallet_ledger),
 (SELECT SUM(balance) FROM wallets))::text`).Scan(&snapshot); err != nil {
		t.Fatal("cannot read target business baseline")
	}
	return snapshot
}

func TestWorkerTargetDeliveryIntegration(t *testing.T) {
	if os.Getenv("SUB2VIDEO_RUN_TARGET_LOAD") != "1" {
		t.Skip("set SUB2VIDEO_RUN_TARGET_LOAD=1 with isolated PostgreSQL and target storage access")
	}
	if runtime.GOOS != "linux" {
		t.Fatal("target load test requires Linux process memory measurements")
	}
	if os.Getenv("SUB2VIDEO_RUN_INTEGRATION") != "1" || os.Getenv("SUB2VIDEO_TEST_DATABASE_URL") == "" {
		t.Fatal("target load requires enabled integration tests and an isolated test database")
	}
	liveDSN := os.Getenv("SUB2VIDEO_TARGET_DATABASE_URL")
	secretKey := os.Getenv("SUB2VIDEO_SECRET_KEY")
	if liveDSN == "" || secretKey == "" {
		t.Fatal("target read-only database URL and storage decryption key are required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	poolConfig, err := pgxpool.ParseConfig(liveDSN)
	if err != nil {
		t.Fatal("invalid target database configuration")
	}
	poolConfig.MaxConns = 2
	poolConfig.ConnConfig.RuntimeParams["default_transaction_read_only"] = "on"
	livePool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		t.Fatal("cannot open target read-only database")
	}
	defer livePool.Close()
	baseline := targetBusinessSnapshot(t, ctx, livePool)
	liveStore := store.New(livePool)
	storageConfig := liveStore.LoadMinIOConfig(ctx, secretKey)
	sourceStorage := miniostorage.New(storageConfig)
	if liveStore.StorageProvider(ctx) != "minio" || !sourceStorage.Configured() {
		t.Fatal("target must have configured MinIO storage")
	}
	var storedURL string
	if err := livePool.QueryRow(ctx, `SELECT result_oss_url FROM generation_tasks
 WHERE status='completed' AND result_oss_url<>'' ORDER BY completed_at DESC LIMIT 1`).Scan(&storedURL); err != nil {
		t.Fatal("existing target delivery fixture required")
	}
	sourceURL, err := sourceStorage.RefreshGetURL(ctx, storedURL, 15*time.Minute)
	if err != nil {
		t.Fatal("cannot sign existing target delivery")
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, sourceURL, nil)
	if err != nil {
		t.Fatal("cannot construct existing delivery read")
	}
	httpClient := &http.Client{Timeout: 90 * time.Second}
	response, err := httpClient.Do(request)
	if err != nil {
		t.Fatal("cannot read existing delivery")
	}
	payload, readErr := io.ReadAll(io.LimitReader(response.Body, (200<<20)+1))
	response.Body.Close()
	if readErr != nil || response.StatusCode != http.StatusOK || len(payload) == 0 || len(payload) > 200<<20 {
		t.Fatal("existing delivery is unavailable or outside the supported file size")
	}
	fileBytes := len(payload)
	fileHash := sha256.Sum256(payload)
	payload = nil
	endpoint := storageConfig.Endpoint
	if strings.Contains(endpoint, "://") {
		parsed, err := url.Parse(endpoint)
		if err != nil {
			t.Fatal("invalid target storage endpoint")
		}
		endpoint = parsed.Host
	}
	objects, err := minioclient.New(endpoint, &minioclient.Options{
		Creds: credentials.NewStaticV4(storageConfig.AccessKey, storageConfig.SecretKey, ""), Secure: storageConfig.UseSSL,
	})
	if err != nil {
		t.Fatal("cannot configure target object client")
	}
	bucket := storageConfig.Bucket
	runPrefix := "worker-test-" + strings.ReplaceAll(store.NewPublicID(), "-", "")[:12]
	var createdKeys []string
	t.Cleanup(func() {
		cleanupCtx, stop := context.WithTimeout(context.Background(), time.Minute)
		defer stop()
		for _, key := range createdKeys {
			if !strings.Contains(key, "/"+runPrefix+"/") {
				t.Error("refusing cleanup outside this run's test prefix")
				continue
			}
			if err := objects.RemoveObject(cleanupCtx, bucket, key, minioclient.RemoveObjectOptions{}); err != nil {
				t.Error("cannot remove an exact test object")
				continue
			}
			if _, err := objects.StatObject(cleanupCtx, bucket, key, minioclient.StatObjectOptions{}); minioclient.ToErrorResponse(err).Code != "NoSuchKey" {
				t.Error("exact test object deletion was not confirmed")
			}
		}
		t.Logf("exact target object cleanup checked: keys=%d prefix=%s", len(createdKeys), runPrefix)
	})
	t.Logf("target fixture: bytes=%d sha256=%x concurrency=4 scanInterval=4s", fileBytes, fileHash)
	for _, megabits := range []int64{0, 20, 10} {
		t.Run(fmt.Sprintf("shared_%d_mbps", megabits), func(t *testing.T) {
			testCtx, st := openWorkerIntegrationStore(t)
			if err := st.SetSettings(testCtx, map[string]string{
				"storage_provider": "minio", "minio_endpoint": storageConfig.Endpoint,
				"minio_access_key": storageConfig.AccessKey, "minio_bucket": bucket,
				"minio_use_ssl": strconv.FormatBool(storageConfig.UseSSL), "minio_public_base": "",
			}); err != nil {
				t.Fatal("cannot configure isolated schema storage")
			}
			if err := st.SaveMinIOSecretKey(testCtx, secretKey, storageConfig.SecretKey); err != nil {
				t.Fatal("cannot encrypt isolated storage credential")
			}
			const taskCount = 8
			bandwidth := &targetBandwidth{bytesSec: megabits * 1000000 / 8}
			var active, peak atomic.Int32
			var metricMu sync.Mutex
			counts := make(map[string]int)
			var sourceStarted, sourceFinished time.Time
			var longestDownload time.Duration
			proxy := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, incoming *http.Request) {
				started := time.Now()
				current := active.Add(1)
				defer active.Add(-1)
				for previous := peak.Load(); current > previous; previous = peak.Load() {
					if peak.CompareAndSwap(previous, current) {
						break
					}
				}
				metricMu.Lock()
				counts[incoming.URL.Path]++
				if sourceStarted.IsZero() {
					sourceStarted = started
				}
				metricMu.Unlock()
				defer func() {
					metricMu.Lock()
					defer metricMu.Unlock()
					sourceFinished = time.Now()
					if duration := time.Since(started); duration > longestDownload {
						longestDownload = duration
					}
				}()
				upstream, err := http.NewRequestWithContext(incoming.Context(), http.MethodGet, sourceURL, nil)
				if err != nil {
					writer.WriteHeader(http.StatusBadGateway)
					return
				}
				source, err := httpClient.Do(upstream)
				if err != nil {
					writer.WriteHeader(http.StatusBadGateway)
					return
				}
				defer source.Body.Close()
				if source.StatusCode != http.StatusOK {
					writer.WriteHeader(http.StatusBadGateway)
					return
				}
				writer.Header().Set("Content-Type", "video/mp4")
				writer.Header().Set("Content-Length", strconv.Itoa(fileBytes))
				buffer := make([]byte, 64<<10)
				for {
					count, readErr := source.Body.Read(buffer)
					if count > 0 {
						if err := bandwidth.wait(incoming.Context(), count); err != nil {
							return
						}
						if _, err := writer.Write(buffer[:count]); err != nil {
							return
						}
					}
					if readErr != nil {
						return
					}
				}
			}))
			t.Cleanup(proxy.Close)
			for index := 0; index < taskCount; index++ {
				taskID, _ := newWorkerIntegrationTask(t, testCtx, st)
				publicID := fmt.Sprintf("%s/%d-%d", runPrefix, megabits, index)
				objectKey := fmt.Sprintf("results/%s/%s.mp4", time.Now().UTC().Format("20060102"), publicID)
				if _, err := objects.StatObject(testCtx, bucket, objectKey, minioclient.StatObjectOptions{}); minioclient.ToErrorResponse(err).Code != "NoSuchKey" {
					t.Fatal("test object key is not confirmed absent")
				}
				createdKeys = append(createdKeys, objectKey)
				if _, err := st.Pool.Exec(testCtx, `UPDATE generation_tasks SET status='running',
 upstream_task_id=$2,upstream_status='WAITING_STORAGE',result_url=$3,next_poll_at=NULL,public_id=$4 WHERE id=$1`,
					taskID, fmt.Sprintf("target-fixture-%d", index), fmt.Sprintf("%s/media/%d", proxy.URL, index), publicID); err != nil {
					t.Fatal(err)
				}
			}
			workerCtx, stop := context.WithCancel(testCtx)
			started := time.Now()
			done := Start(workerCtx, st, config.Config{SecretKey: secretKey, ProviderWorkerConcurrency: 4}, 4*time.Second)
			t.Cleanup(func() { stop(); awaitQueueStop(t, done) })
			ticker := time.NewTicker(100 * time.Millisecond)
			defer ticker.Stop()
			timeout := time.NewTimer(150 * time.Second)
			defer timeout.Stop()
			var peakRSS int64
			for {
				rss, err := targetRSS()
				if err != nil {
					t.Fatal("cannot measure target process memory")
				}
				if rss > peakRSS {
					peakRSS = rss
				}
				if rss > 1<<30 {
					t.Fatal("target load exceeded its 1 GiB process memory budget")
				}
				var completed int
				if err := st.Pool.QueryRow(testCtx, "SELECT COUNT(*) FROM generation_tasks WHERE status='completed'").Scan(&completed); err != nil {
					t.Fatal(err)
				}
				if completed == taskCount {
					break
				}
				select {
				case <-ticker.C:
				case <-timeout.C:
					t.Fatal("target delivery load did not complete within 150 seconds")
				case <-testCtx.Done():
					t.Fatal(testCtx.Err())
				}
			}
			elapsed := time.Since(started)
			stop()
			awaitQueueStop(t, done)
			if peak.Load() > 4 || active.Load() != 0 {
				t.Fatalf("target concurrency/drain mismatch: peak=%d active=%d", peak.Load(), active.Load())
			}
			metricMu.Lock()
			defer metricMu.Unlock()
			if len(counts) != taskCount {
				t.Fatalf("target media requests=%d want=%d", len(counts), taskCount)
			}
			for _, count := range counts {
				if count != 1 {
					t.Error("target media was downloaded more than once")
				}
			}
			rows, err := st.Pool.Query(testCtx, "SELECT result_oss_url FROM generation_tasks ORDER BY id")
			if err != nil {
				t.Fatal(err)
			}
			var delivered []string
			for rows.Next() {
				var deliveredURL string
				if err := rows.Scan(&deliveredURL); err != nil {
					t.Fatal(err)
				}
				delivered = append(delivered, deliveredURL)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				t.Fatal(err)
			}
			for _, deliveredURL := range delivered {
				parsed, err := url.Parse(deliveredURL)
				if err != nil || !strings.HasPrefix(parsed.Path, "/"+bucket+"/results/") || !strings.Contains(parsed.Path, "/"+runPrefix+"/") {
					t.Fatal("delivery escaped its test prefix")
				}
				object, err := objects.GetObject(testCtx, bucket, strings.TrimPrefix(parsed.Path, "/"+bucket+"/"), minioclient.GetObjectOptions{})
				if err != nil {
					t.Fatal("cannot read delivered test object")
				}
				digest := sha256.New()
				count, readErr := io.Copy(digest, io.LimitReader(object, int64(fileBytes)+1))
				object.Close()
				if readErr != nil || count != int64(fileBytes) || string(digest.Sum(nil)) != string(fileHash[:]) {
					t.Fatal("real target delivery failed its size/hash check")
				}
			}
			var charges, refunds, completions, badOrders int
			if err := st.Pool.QueryRow(testCtx, `SELECT
 (SELECT COUNT(*) FROM wallet_ledger WHERE type='task_charge'),
 (SELECT COUNT(*) FROM wallet_ledger WHERE type='task_refund'),
 (SELECT COUNT(*) FROM provider_task_events WHERE event_type='completed'),
 (SELECT COUNT(*) FROM consumption_orders WHERE status<>'paid')`).Scan(&charges, &refunds, &completions, &badOrders); err != nil {
				t.Fatal(err)
			}
			if charges != taskCount || refunds != 0 || completions != taskCount || badOrders != 0 {
				t.Fatalf("target billing/audit mismatch: charges=%d refunds=%d completions=%d badOrders=%d", charges, refunds, completions, badOrders)
			}
			sourceMbps := float64(taskCount*fileBytes*8) / sourceFinished.Sub(sourceStarted).Seconds() / 1000000
			t.Logf("target load: sharedCapMbps=%d tasks=%d fileBytes=%d elapsed=%s maxSourceRequest=%s measuredSourceMbps=%.2f peakDownloads=%d peakRSSMiB=%.1f poolWaits=%d hashChecks=%d refunds=%d", megabits, taskCount, fileBytes, elapsed.Round(time.Millisecond), longestDownload.Round(time.Millisecond), sourceMbps, peak.Load(), float64(peakRSS)/(1<<20), st.Pool.Stat().EmptyAcquireCount(), len(delivered), refunds)
		})
	}
	if after := targetBusinessSnapshot(t, ctx, livePool); after != baseline {
		t.Fatal("target business baseline changed during the load run")
	}
	t.Log("target business task/order/ledger counts and wallet total unchanged")
}
