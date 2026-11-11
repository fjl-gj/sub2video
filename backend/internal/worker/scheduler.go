package worker

import (
	"context"
	"log"
	"sync"
	"time"

	"github.com/sbu2video/backend/internal/store"
)

func runProviderQueue(
	ctx context.Context,
	ticks <-chan time.Time,
	concurrency int,
	load func(context.Context) ([]store.ProviderTask, error),
	process func(context.Context, *store.ProviderTask),
) {
	var running sync.WaitGroup
	defer running.Wait()
	completed := make(chan int64, concurrency)
	active := make(map[int64]bool)
	var pending []store.ProviderTask

	for {
		for len(pending) > 0 && len(active) < concurrency && ctx.Err() == nil {
			task := pending[0]
			pending = pending[1:]
			if active[task.ID] {
				continue
			}
			active[task.ID] = true
			running.Add(1)
			go func(task store.ProviderTask) {
				defer running.Done()
				if ctx.Err() == nil {
					process(ctx, &task)
				}
				completed <- task.ID
			}(task)
		}
		select {
		case <-ctx.Done():
			return
		case id := <-completed:
			delete(active, id)
		case _, open := <-ticks:
			if !open || ctx.Err() != nil {
				return
			}
			tasks, err := load(ctx)
			if err != nil {
				log.Printf("provider worker: %v", err)
				continue
			}
			pending = nil
			queued := make(map[int64]bool)
			for _, task := range tasks {
				if !active[task.ID] && !queued[task.ID] {
					pending = append(pending, task)
					queued[task.ID] = true
				}
			}
		}
	}
}
