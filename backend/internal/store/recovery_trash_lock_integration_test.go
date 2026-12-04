package store

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestTaskRecoverySerializesWithProjectTrashIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin, created, id, token := reconciliationFixture(t, env)
	project, err := env.store.CreateProject(env.ctx, admin.ID, "恢复与回收站", "", false)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET project_public_id=$2 WHERE id=$1`, id, project.ID); err != nil {
		t.Fatal(err)
	}
	if err := env.store.MarkTaskSubmittedWithToken(env.ctx, id, "old-recovery-task", "RUNNING", token); err != nil {
		t.Fatal(err)
	}
	if err := env.store.FailTaskUpstreamWithToken(env.ctx, id, "供应商执行超时", token); err != nil {
		t.Fatal(err)
	}
	in := recoveryInput(t, env, created.Task.ID, "continue")
	trashTx, err := env.pool.Begin(env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer trashTx.Rollback(env.ctx)
	if err := lockTrash(env.ctx, trashTx, admin.ID); err != nil {
		t.Fatal(err)
	}
	var trashPID int32
	if err := trashTx.QueryRow(env.ctx, `SELECT pg_backend_pid()`).Scan(&trashPID); err != nil {
		t.Fatal(err)
	}
	// One dedicated connection gives the recovery transaction a known backend
	// PID, so the test observes a real lock wait instead of relying on a sleep.
	poolCfg := env.pool.Config()
	poolCfg.MaxConns, poolCfg.MinConns = 1, 0
	recoveryPool, err := pgxpool.NewWithConfig(env.ctx, poolCfg)
	if err != nil {
		t.Fatal(err)
	}
	recoveryCtx, cancelRecovery := context.WithCancel(env.ctx)
	defer func() {
		cancelRecovery()
		_ = trashTx.Rollback(env.ctx)
		recoveryPool.Close()
	}()
	var recoveryPID int32
	if err := recoveryPool.QueryRow(env.ctx, `SELECT pg_backend_pid()`).Scan(&recoveryPID); err != nil {
		t.Fatal(err)
	}
	recoveryStore := New(recoveryPool)
	done := make(chan error, 1)
	go func() {
		_, err := recoveryStore.ReconcileTaskSubmission(recoveryCtx, admin.ID, created.Task.ID, in)
		done <- err
	}()
	deadline := time.After(5 * time.Second)
	tick := time.NewTicker(10 * time.Millisecond)
	defer tick.Stop()
	for {
		var waiting bool
		if err := env.pool.QueryRow(env.ctx, `SELECT $1::integer=ANY(pg_blocking_pids($2::integer))`, trashPID, recoveryPID).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting {
			break
		}
		select {
		case err := <-done:
			t.Fatalf("recovery bypassed project trash serialization: %v", err)
		case <-deadline:
			t.Fatal("recovery did not reach the expected trash lock")
		case <-tick.C:
		}
	}
	// This is the same committed state as a project deletion that has already
	// passed its no-active-task check while owning the user trash lock.
	if _, err := trashTx.Exec(env.ctx, `UPDATE projects SET trashed_at=NOW(),trash_expires_at=NOW()+INTERVAL '1 day' WHERE public_id=$1`, project.ID); err != nil {
		t.Fatal(err)
	}
	if err := trashTx.Commit(env.ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, ErrNotFound) {
		t.Fatalf("recovery resumed inside trashed project: %v", err)
	}
	var status string
	if err := env.pool.QueryRow(env.ctx, `SELECT status FROM generation_tasks WHERE id=$1`, id).Scan(&status); err != nil || status != "failed" {
		t.Fatalf("blocked recovery changed task: %s %v", status, err)
	}
	if _, err := env.store.RestoreProject(env.ctx, admin.ID, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ReconcileTaskSubmission(env.ctx, admin.ID, created.Task.ID, in); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.TrashProject(env.ctx, admin.ID, project.ID); !errors.Is(err, ErrTrashConflict) {
		t.Fatalf("project deletion ignored recovered active task: %v", err)
	}
	if balance, err := env.store.GetBalance(env.ctx, admin.ID); err != nil || balance != 100 {
		t.Fatalf("recovery lock changed historical refund: %v %v", balance, err)
	}
}
