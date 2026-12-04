package store

import (
	"encoding/json"
	"errors"
	"slices"
	"sync"
	"testing"
)

func recoveryInput(t *testing.T, env *integrationStore, publicID, action string) TaskReconciliationInput {
	t.Helper()
	detail, err := env.store.GetAdminTaskDetail(env.ctx, publicID)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(detail["recoveryActions"].([]string), action) {
		t.Fatalf("missing %s in recovery actions: %v", action, detail["recoveryActions"])
	}
	return TaskReconciliationInput{Action: action, Evidence: "管理员已核对供应商记录与当前交付状态", Confirmed: true, RecoveryVersion: detail["recoveryVersion"].(string)}
}

func expireAndHoldRecovery(t *testing.T, env *integrationStore, id int64) string {
	t.Helper()
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET execution_deadline=NOW()-INTERVAL '1 second',next_poll_at=NOW(),claim_expires_at=NULL WHERE id=$1`, id); err != nil {
		t.Fatal(err)
	}
	claimed, token, err := env.store.ClaimTaskForPollWithToken(env.ctx, id)
	if err != nil || !claimed {
		t.Fatalf("poll claim=%v err=%v", claimed, err)
	}
	if err := env.store.HoldTaskForExecutionReview(env.ctx, id, token); err != nil {
		t.Fatal(err)
	}
	return token
}

func TestTaskRecoveryVersionedContinuationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin, created, id, submitToken := reconciliationFixture(t, env)
	if err := env.store.MarkTaskSubmittedWithToken(env.ctx, id, "accepted-recovery-1", "RUNNING", submitToken); err != nil {
		t.Fatal(err)
	}
	oldToken := expireAndHoldRecovery(t, env, id)
	if err := env.store.FailTaskUpstreamWithToken(env.ctx, id, "late poll failure", oldToken); !errors.Is(err, ErrNotFound) {
		t.Fatalf("review did not fence old worker: %v", err)
	}
	if claimed, _, err := env.store.ClaimTaskForPollWithToken(env.ctx, id); err != nil || claimed {
		t.Fatalf("review automatically polled: %v %v", claimed, err)
	}
	first := recoveryInput(t, env, created.Task.ID, "continue")
	var wg sync.WaitGroup
	errs := make(chan error, 4)
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := env.store.ReconcileTaskSubmission(env.ctx, admin.ID, created.Task.ID, first)
			errs <- err
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	// A later timeout is a new decision, while a delayed replay of the first
	// decision must not release that new review or grant another time window.
	expireAndHoldRecovery(t, env, id)
	second := recoveryInput(t, env, created.Task.ID, "continue")
	if second.RecoveryVersion == first.RecoveryVersion {
		t.Fatal("new review reused its predecessor version")
	}
	out, err := env.store.ReconcileTaskSubmission(env.ctx, admin.ID, created.Task.ID, first)
	if err != nil || !out.AlreadyResolved {
		t.Fatalf("old replay=%+v err=%v", out, err)
	}
	stillHeld := recoveryInput(t, env, created.Task.ID, "continue")
	if stillHeld.RecoveryVersion != second.RecoveryVersion {
		t.Fatal("late replay changed current review")
	}
	conflict := first
	conflict.Action = "refund_accepted"
	if _, err := env.store.ReconcileTaskSubmission(env.ctx, admin.ID, created.Task.ID, conflict); !errors.Is(err, ErrReconciliationConflict) {
		t.Fatalf("conflicting old decision allowed: %v", err)
	}
	if _, err := env.store.ReconcileTaskSubmission(env.ctx, admin.ID, created.Task.ID, second); err != nil {
		t.Fatal(err)
	}
	var audits, refunds int
	var balance float64
	if err := env.pool.QueryRow(env.ctx, `SELECT (SELECT COUNT(*) FROM admin_audit_logs WHERE target_id=$1 AND action='task.recovery'),(SELECT COUNT(*) FROM wallet_ledger WHERE ref_id=$1 AND type='task_refund'),(SELECT balance::float8 FROM wallets WHERE user_id=$2)`, created.Task.ID, admin.ID).Scan(&audits, &refunds, &balance); err != nil {
		t.Fatal(err)
	}
	if audits != 2 || refunds != 0 || balance != created.Balance {
		t.Fatalf("audits=%d refunds=%d balance=%v", audits, refunds, balance)
	}
}

func TestTaskRecoveryLegacyRefundPreservedOnDeliveryIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin, created, id, token := reconciliationFixture(t, env)
	if err := env.store.MarkTaskSubmittedWithToken(env.ctx, id, "old-timeout-result", "RUNNING", token); err != nil {
		t.Fatal(err)
	}
	if err := env.store.FailTaskUpstreamWithToken(env.ctx, id, "供应商执行超时", token); err != nil {
		t.Fatal(err)
	}
	in := recoveryInput(t, env, created.Task.ID, "continue")
	detail, err := env.store.GetAdminTaskDetail(env.ctx, created.Task.ID)
	if err != nil || detail["refundAmount"] != created.Task.Cost || detail["orderStatus"] != "refunded" {
		t.Fatalf("legacy refund missing from admin detail: %v %v", detail, err)
	}
	if _, err := env.store.ReconcileTaskSubmission(env.ctx, admin.ID, created.Task.ID, in); err != nil {
		t.Fatal(err)
	}
	claimed, pollToken, err := env.store.ClaimTaskForPollWithToken(env.ctx, id)
	if err != nil || !claimed {
		t.Fatalf("legacy continuation not pollable: %v %v", claimed, err)
	}
	if err := env.store.CompleteTaskUpstreamWithToken(env.ctx, id, "https://provider.test/result", "https://storage.test/result", 5, pollToken); err != nil {
		t.Fatal(err)
	}
	var balance float64
	var status, order string
	var refunds, debits int
	if err := env.pool.QueryRow(env.ctx, `SELECT t.status,w.balance::float8,o.status,(SELECT COUNT(*) FROM wallet_ledger WHERE ref_id=t.public_id AND type='task_refund'),(SELECT COUNT(*) FROM wallet_ledger WHERE ref_id IN (t.public_id,o.public_id) AND type='task_charge') FROM generation_tasks t JOIN wallets w ON w.user_id=t.user_id JOIN consumption_orders o ON o.task_id=t.id WHERE t.id=$1`, id).Scan(&status, &balance, &order, &refunds, &debits); err != nil {
		t.Fatal(err)
	}
	if status != "completed" || balance != 100 || order != "refunded" || refunds != 1 || debits != 1 {
		t.Fatalf("legacy delivery altered billing: status=%s balance=%v order=%s refunds=%d debits=%d", status, balance, order, refunds, debits)
	}
}

func TestTaskRecoveryImageKnownSuccessAtomicRefundIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	u, project, cfg := imageFixture(t, env)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, u.ID); err != nil {
		t.Fatal(err)
	}
	created, err := env.store.CreateImageTask(env.ctx, u.ID, imageInput(project, cfg.Revision, "image-recovery-known-success"))
	if err != nil {
		t.Fatal(err)
	}
	task, err := env.store.ClaimImageTask(env.ctx)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.store.StartImageSubmit(env.ctx, task); err != nil {
		t.Fatal(err)
	}
	task.Usage = json.RawMessage(`{"total_tokens":7}`)
	if err := env.store.MarkImageDeliveryReview(env.ctx, task, "known-generated-image", "图片已生成，本地保存失败，请管理员核对"); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ClaimImageTask(env.ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("known success was submitted again: %v", err)
	}
	in := recoveryInput(t, env, created.Task.ID, "refund_accepted")
	if _, err := env.pool.Exec(env.ctx, `CREATE FUNCTION reject_recovery_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected audit failure'; END $$; CREATE TRIGGER reject_recovery_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION reject_recovery_audit()`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ReconcileTaskSubmission(env.ctx, u.ID, created.Task.ID, in); err == nil {
		t.Fatal("refund committed despite failed audit")
	}
	if balance, _ := env.store.GetBalance(env.ctx, u.ID); balance != 9.75 {
		t.Fatalf("partial refund: %v", balance)
	}
	if _, err := env.pool.Exec(env.ctx, `DROP TRIGGER reject_recovery_audit ON admin_audit_logs`); err != nil {
		t.Fatal(err)
	}
	for i := range 2 {
		out, err := env.store.ReconcileTaskSubmission(env.ctx, u.ID, created.Task.ID, in)
		if err != nil || out.Refund != 0.25 || out.AlreadyResolved != (i > 0) {
			t.Fatalf("refund=%+v err=%v", out, err)
		}
	}
	var refunds int
	var usage, upstream, order string
	if err := env.pool.QueryRow(env.ctx, `SELECT t.cost_snapshot->>'total_tokens',t.upstream_status,o.status,(SELECT COUNT(*) FROM wallet_ledger WHERE ref_id=t.public_id AND type='task_refund') FROM generation_tasks t JOIN consumption_orders o ON o.task_id=t.id WHERE t.id=$1`, task.InternalID).Scan(&usage, &upstream, &order, &refunds); err != nil {
		t.Fatal(err)
	}
	if balance, _ := env.store.GetBalance(env.ctx, u.ID); balance != 10 || refunds != 1 || usage != "7" || upstream != "FAILED" || order != "refunded" {
		t.Fatalf("refund lost cost facts: balance=%v refunds=%d usage=%s upstream=%s order=%s", balance, refunds, usage, upstream, order)
	}
}
