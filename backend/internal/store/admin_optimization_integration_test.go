package store

import (
	"errors"
	"sync"
	"testing"
)

func TestAdminCancellationAuditAtomicAndIdempotentIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	owner := newIntegrationUser(t, env, 100)
	admin := newIntegrationUser(t, env, 0)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	created, err := env.store.CreateTaskDirect(env.ctx, owner.ID, DirectTaskInput{DirectRouteRequest: seededDirectRequest("mode_text_to_video", "mdl_h3"), ClientRequestID: "cancel-audit-" + NewPublicID(), Prompt: "测试镜头", Title: "取消审计"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := env.store.AdminCancelTask(env.ctx, owner.ID, created.Task.ID); !errors.Is(err, ErrReconciliationForbidden) {
		t.Fatalf("ordinary user cancellation: %v", err)
	}
	if _, err := env.pool.Exec(env.ctx, `CREATE FUNCTION reject_cancel_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='task.cancel_refund' THEN RAISE EXCEPTION 'isolated cancel audit failure'; END IF; RETURN NEW; END $$;
CREATE TRIGGER reject_cancel_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION reject_cancel_audit()`); err != nil {
		t.Fatal(err)
	}
	if _, _, err := env.store.AdminCancelTask(env.ctx, admin.ID, created.Task.ID); err == nil {
		t.Fatal("cancellation committed without its audit")
	}
	var status, orderStatus string
	var balance float64
	var refunds, audits int
	read := func() {
		t.Helper()
		if err := env.pool.QueryRow(env.ctx, `SELECT t.status,w.balance::float8,o.status,
(SELECT COUNT(*) FROM wallet_ledger WHERE ref_type='task' AND ref_id=t.public_id AND type='task_refund'),
(SELECT COUNT(*) FROM admin_audit_logs WHERE target_type='task' AND target_id=t.public_id AND action='task.cancel_refund')
FROM generation_tasks t JOIN wallets w ON w.user_id=t.user_id JOIN consumption_orders o ON o.task_id=t.id WHERE t.public_id=$1`, created.Task.ID).Scan(&status, &balance, &orderStatus, &refunds, &audits); err != nil {
			t.Fatal(err)
		}
	}
	read()
	if status != "queued" || balance != created.Balance || orderStatus != "paid" || refunds != 0 || audits != 0 {
		t.Fatalf("partial rollback: status=%s balance=%v order=%s refunds=%d audits=%d", status, balance, orderStatus, refunds, audits)
	}
	if _, err := env.pool.Exec(env.ctx, `DROP TRIGGER reject_cancel_audit ON admin_audit_logs`); err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 4)
	var workers sync.WaitGroup
	for range 4 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			<-start
			_, refund, err := env.store.AdminCancelTask(env.ctx, admin.ID, created.Task.ID)
			if err == nil && refund != created.Task.Cost {
				err = errors.New("replay did not return recorded refund")
			}
			results <- err
		}()
	}
	close(start)
	workers.Wait()
	close(results)
	for err := range results {
		if err != nil {
			t.Fatal(err)
		}
	}
	read()
	if status != "failed" || balance != 100 || orderStatus != "refunded" || refunds != 1 || audits != 1 {
		t.Fatalf("duplicate cancellation: status=%s balance=%v order=%s refunds=%d audits=%d", status, balance, orderStatus, refunds, audits)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='user' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := env.store.AdminCancelTask(env.ctx, admin.ID, created.Task.ID); !errors.Is(err, ErrReconciliationForbidden) {
		t.Fatalf("revoked administrator can replay: %v", err)
	}
}

func TestAdminReviewFilterMatchesRowsCountsAndPaginationIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	owner := newIntegrationUser(t, env, 0)
	var imageID string
	for _, item := range []struct {
		kind, status, upstream, title string
		uncertain                     bool
	}{
		{"video", "running", "EXECUTION_REVIEW", "opt-review video overdue", true},
		{"image", "running", "DELIVERY_REVIEW", "opt-review image delivery", true},
		{"video", "running", "RUNNING", "opt-review ordinary running", false},
		{"image", "queued", "SUBMIT_UNKNOWN", "opt-review legacy uncertain", false},
		{"video", "failed", "EXECUTION_REVIEW", "opt-review terminal failed", true},
		{"video", "completed", "SUCCESS", "opt-review terminal complete", true},
		{"image", "running", "DELIVERY_REVIEW", "outside keyword", true},
	} {
		id := NewTaskID()
		if item.title == "opt-review image delivery" {
			imageID = id
		}
		if _, err := env.pool.Exec(env.ctx, `INSERT INTO generation_tasks(public_id,user_id,title,workflow,status,duration_sec,resolution,cost,task_kind,upstream_status,submit_uncertain)
VALUES($1,$2,$3,'fixture',$4,0,'fixture',0,$5,$6,$7)`, id, owner.ID, item.title, item.status, item.kind, item.upstream, item.uncertain); err != nil {
			t.Fatal(err)
		}
	}
	rows, total, counts, err := env.store.ListAdminTasks(env.ctx, "待核对", "opt-review", 1, 20, "")
	if err != nil || total != 3 || len(rows) != 3 || counts["全部"] != 6 || counts["待核对"] != 3 || counts["生成中"] != 3 {
		t.Fatalf("review filter/counts: rows=%d total=%d counts=%v err=%v", len(rows), total, counts, err)
	}
	for _, row := range rows {
		if !row.ReviewRequired || row.Status == "失败" || row.Status == "已完成" {
			t.Fatalf("incorrect review row: %+v", row)
		}
	}
	first, total, counts, err := env.store.ListAdminTasks(env.ctx, "待核对", "opt-review", 1, 1, "image")
	if err != nil || total != 2 || len(first) != 1 || counts["全部"] != 2 || counts["待核对"] != 2 {
		t.Fatalf("image review filter: %v %v", counts, err)
	}
	second, _, _, err := env.store.ListAdminTasks(env.ctx, "待核对", "opt-review", 2, 1, "image")
	if err != nil || len(second) != 1 || first[0].ID == second[0].ID {
		t.Fatalf("review pagination: %v", err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE generation_tasks SET submit_uncertain=FALSE,upstream_status='WAITING_STORAGE' WHERE public_id=$1`, imageID); err != nil {
		t.Fatal(err)
	}
	_, total, counts, err = env.store.ListAdminTasks(env.ctx, "待核对", "opt-review", 1, 20, "")
	if err != nil || total != 2 || counts["全部"] != 6 || counts["待核对"] != 2 {
		t.Fatalf("resolved task remains in review filter: total=%d counts=%v err=%v", total, counts, err)
	}
}
