package worker

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/store"
)

func receiveTaskID(t *testing.T, events <-chan int64) int64 {
	t.Helper()
	select {
	case id := <-events:
		return id
	case <-time.After(5 * time.Second):
		t.Fatal("worker did not make progress")
		return 0
	}
}

func awaitQueueStop(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("worker did not drain")
	}
}

func TestProviderQueueRefillsAcrossTicksWhileSlowTaskRuns(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	ticks := make(chan time.Time, 1)
	done := make(chan struct{})
	started := make(chan int64, 16)
	finished := make(chan int64, 16)
	release := make(chan struct{})
	slowStarted := make(chan struct{})
	var active, peak, slowStarts atomic.Int32
	loads := 0
	load := func(context.Context) ([]store.ProviderTask, error) {
		loads++
		if loads == 1 {
			return []store.ProviderTask{{ID: 1}, {ID: 2}, {ID: 3}}, nil
		}
		return []store.ProviderTask{{ID: 1}, {ID: 4}, {ID: 4}}, nil
	}
	process := func(ctx context.Context, task *store.ProviderTask) {
		current := active.Add(1)
		for previous := peak.Load(); current > previous; previous = peak.Load() {
			if peak.CompareAndSwap(previous, current) {
				break
			}
		}
		defer active.Add(-1)
		started <- task.ID
		if task.ID == 1 {
			slowStarts.Add(1)
			close(slowStarted)
			select {
			case <-release:
			case <-ctx.Done():
			}
		} else {
			select {
			case <-slowStarted:
			case <-ctx.Done():
			}
		}
		finished <- task.ID
	}
	go func() {
		defer close(done)
		runProviderQueue(ctx, ticks, 2, load, process)
	}()
	t.Cleanup(func() { cancel(); awaitQueueStop(t, done) })
	ticks <- time.Now()
	seen := map[int64]bool{}
	for len(seen) < 3 {
		seen[receiveTaskID(t, started)] = true
	}
	for count := 0; count < 2; count++ {
		if id := receiveTaskID(t, finished); id == 1 {
			t.Fatal("slow task finished before release")
		}
	}
	ticks <- time.Now()
	if id := receiveTaskID(t, started); id != 4 {
		t.Fatalf("next tick blocked or restarted an active task: %d", id)
	}
	if id := receiveTaskID(t, finished); id != 4 {
		t.Fatalf("unexpected completion: %d", id)
	}
	close(release)
	if id := receiveTaskID(t, finished); id != 1 {
		t.Fatalf("unexpected slow completion: %d", id)
	}
	cancel()
	awaitQueueStop(t, done)
	if peak.Load() != 2 || slowStarts.Load() != 1 || active.Load() != 0 {
		t.Fatalf("invalid concurrency: peak=%d slowStarts=%d active=%d", peak.Load(), slowStarts.Load(), active.Load())
	}
	select {
	case id := <-started:
		t.Fatalf("duplicate task scheduled: %d", id)
	default:
	}
}

func TestProviderQueueCancellationDrainsWithoutStartingPendingTasks(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	ticks := make(chan time.Time, 1)
	done := make(chan struct{})
	started := make(chan int64, 3)
	cancelled := make(chan int64, 2)
	finalize := make(chan struct{})
	load := func(context.Context) ([]store.ProviderTask, error) {
		return []store.ProviderTask{{ID: 1}, {ID: 2}, {ID: 3}}, nil
	}
	process := func(ctx context.Context, task *store.ProviderTask) {
		started <- task.ID
		<-ctx.Done()
		cancelled <- task.ID
		<-finalize
	}
	go func() {
		defer close(done)
		runProviderQueue(ctx, ticks, 2, load, process)
	}()
	t.Cleanup(func() { cancel(); close(finalize); awaitQueueStop(t, done) })
	ticks <- time.Now()
	receiveTaskID(t, started)
	receiveTaskID(t, started)
	cancel()
	receiveTaskID(t, cancelled)
	receiveTaskID(t, cancelled)
	select {
	case <-done:
		t.Fatal("worker exited before in-flight finalization")
	default:
	}
	select {
	case id := <-started:
		t.Fatalf("pending task started after cancellation: %d", id)
	default:
	}
}

func TestProviderQueueRetriesSelectionOnNextTickAfterError(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	ticks := make(chan time.Time, 1)
	done := make(chan struct{})
	loaded := make(chan int64, 2)
	processed := make(chan int64, 1)
	loads := 0
	load := func(context.Context) ([]store.ProviderTask, error) {
		loads++
		loaded <- int64(loads)
		if loads == 1 {
			return nil, errors.New("temporary database failure")
		}
		return []store.ProviderTask{{ID: 7}}, nil
	}
	go func() {
		defer close(done)
		runProviderQueue(ctx, ticks, 1, load, func(_ context.Context, task *store.ProviderTask) { processed <- task.ID })
	}()
	t.Cleanup(func() { cancel(); awaitQueueStop(t, done) })
	ticks <- time.Now()
	receiveTaskID(t, loaded)
	ticks <- time.Now()
	if id := receiveTaskID(t, processed); id != 7 {
		t.Fatalf("unexpected task after recovery: %d", id)
	}
}
