package store

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestAdminFinanceLedgerAndRedemptionLifecycle(t *testing.T) {
	env := openIntegrationStore(t)
	admin := newIntegrationUser(t, env, 0)
	user := newIntegrationUser(t, env, 0)
	second := newIntegrationUser(t, env, 0)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	issued, err := env.store.IssueRedeemCode(env.ctx, admin.ID, RedeemCodeIssue{RequestID: "finance-lifecycle", ExpectedRevision: "0", Amount: 12.5, MaxUses: 2, ExpiresAt: time.Now().Add(time.Hour), Label: "首次体验"})
	if err != nil {
		t.Fatal(err)
	}
	var id string
	if err := env.pool.QueryRow(env.ctx, `SELECT id::text FROM redeem_codes WHERE code=$1`, issued.Code).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err = env.store.Redeem(env.ctx, user.ID, issued.Code); err != nil {
		t.Fatal(err)
	}
	ledger, err := env.store.ListAdminCustomerTransactions(env.ctx, admin.ID, user.PublicID, 1, 20)
	if err != nil || ledger.Total != 1 || ledger.Balance != 12.5 || len(ledger.Items) != 1 {
		t.Fatalf("ledger=%+v err=%v", ledger, err)
	}
	entry := ledger.Items[0]
	if entry.Amount != 12.5 || entry.BalanceAfter != 12.5 || entry.TypeCode != "redeem" || entry.Type != "兑换到账" || entry.RefID != maskedRedeemCode(issued.Code) {
		t.Fatalf("unexpected ledger entry %+v", entry)
	}
	encoded, err := json.Marshal(ledger)
	if err != nil || strings.Contains(string(encoded), issued.Code) {
		t.Fatal("ledger response must not expose the full redemption code")
	}
	if _, err = env.store.ListAdminCustomerTransactions(env.ctx, user.ID, second.PublicID, 1, 20); !errors.Is(err, ErrCustomerForbidden) {
		t.Fatalf("non-admin ledger access: %v", err)
	}
	if _, err = env.store.ListAdminCustomerTransactions(env.ctx, admin.ID, "usr_missing", 1, 20); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown customer: %v", err)
	}
	codes, err := env.store.ListAdminRedeemCodes(env.ctx, admin.ID, 1, 1, "active", "首次")
	if err != nil || codes.Total != 1 || len(codes.Items) != 1 || codes.Items[0].ID != id || codes.Items[0].UsedCount != 1 {
		t.Fatalf("codes=%+v err=%v", codes, err)
	}
	encoded, _ = json.Marshal(codes)
	if strings.Contains(string(encoded), issued.Code) {
		t.Fatal("redeem list exposed full code")
	}
	uses, err := env.store.ListAdminRedeemUses(env.ctx, admin.ID, id, 1, 20)
	if err != nil || uses.Total != 1 || len(uses.Items) != 1 || uses.Items[0].UserID != user.PublicID || uses.Items[0].Amount != 12.5 {
		t.Fatalf("uses=%+v err=%v", uses, err)
	}
	if _, err = env.store.RevokeAdminRedeemCode(env.ctx, user.ID, id); !errors.Is(err, ErrCustomerForbidden) {
		t.Fatalf("non-admin revoke: %v", err)
	}
	first, err := env.store.RevokeAdminRedeemCode(env.ctx, admin.ID, id)
	if err != nil || first.AlreadyRevoked || first.RevokedAt.IsZero() {
		t.Fatalf("first revoke=%+v err=%v", first, err)
	}
	again, err := env.store.RevokeAdminRedeemCode(env.ctx, admin.ID, id)
	if err != nil || !again.AlreadyRevoked || !first.RevokedAt.Equal(again.RevokedAt) {
		t.Fatalf("repeated revoke=%+v err=%v", again, err)
	}
	if _, err = env.store.Redeem(env.ctx, second.ID, issued.Code); err == nil {
		t.Fatal("revoked code must reject later redemption")
	}
	var auditCount int
	var auditText string
	if err = env.pool.QueryRow(env.ctx, `SELECT COUNT(*),COALESCE(string_agg(details::text,''),'') FROM admin_audit_logs WHERE action='redeem_code.revoke' AND target_id=$1`, id).Scan(&auditCount, &auditText); err != nil || auditCount != 1 || strings.Contains(auditText, issued.Code) {
		t.Fatalf("audit count=%d err=%v", auditCount, err)
	}
	ledger, err = env.store.ListAdminCustomerTransactions(env.ctx, admin.ID, user.PublicID, 1, 20)
	if err != nil || ledger.Balance != 12.5 || ledger.Total != 1 {
		t.Fatal("revocation must preserve credited funds and historical ledger")
	}
	uses, err = env.store.ListAdminRedeemUses(env.ctx, admin.ID, id, 2, 1)
	if err != nil || uses.Total != 1 || len(uses.Items) != 0 {
		t.Fatalf("usage pagination=%+v err=%v", uses, err)
	}
}

func TestAdminFinanceLegacyStatesAndRevocationRollback(t *testing.T) {
	env := openIntegrationStore(t)
	admin := newIntegrationUser(t, env, 0)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO redeem_codes(code,amount,label,max_uses,used_count,expires_at) VALUES
 ('LEGACY-UNLIMITED',1,'legacy',NULL,2,NULL),
 ('LEGACY-EXPIRED',1,'legacy',10,1,NOW()-INTERVAL '1 day'),
 ('LEGACY-EXHAUSTED',1,'legacy',1,1,NOW()-INTERVAL '1 day')`); err != nil {
		t.Fatal(err)
	}
	for _, status := range []string{"active", "expired", "exhausted"} {
		codes, err := env.store.ListAdminRedeemCodes(env.ctx, admin.ID, 1, 20, status, "legacy")
		if err != nil || codes.Total != 1 || len(codes.Items) != 1 || codes.Items[0].Status != status {
			t.Fatalf("state %s codes=%+v err=%v", status, codes, err)
		}
	}
	var id string
	if err := env.pool.QueryRow(env.ctx, `SELECT id::text FROM redeem_codes WHERE code='LEGACY-EXHAUSTED'`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `CREATE FUNCTION reject_finance_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='redeem_code.revoke' THEN RAISE EXCEPTION 'isolated audit failure'; END IF; RETURN NEW; END $$;
 CREATE TRIGGER reject_finance_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION reject_finance_audit()`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.RevokeAdminRedeemCode(env.ctx, admin.ID, id); err == nil {
		t.Fatal("audit failure must fail revocation")
	}
	var revoked bool
	if err := env.pool.QueryRow(env.ctx, `SELECT revoked_at IS NOT NULL FROM redeem_codes WHERE id=$1`, id).Scan(&revoked); err != nil || revoked {
		t.Fatalf("revocation was not rolled back: %v", err)
	}
	if _, err := env.pool.Exec(env.ctx, `DROP TRIGGER reject_finance_audit ON admin_audit_logs`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.RevokeAdminRedeemCode(env.ctx, admin.ID, id); err != nil {
		t.Fatal(err)
	}
	codes, err := env.store.ListAdminRedeemCodes(env.ctx, admin.ID, 1, 20, "revoked", "legacy")
	if err != nil || codes.Total != 1 || codes.Items[0].ID != id {
		t.Fatalf("revoked priority codes=%+v err=%v", codes, err)
	}
	if _, err := env.store.ListAdminRedeemCodes(env.ctx, admin.ID, 1, 20, "unsupported", ""); !errors.Is(err, ErrAdminFinanceInput) {
		t.Fatalf("unsupported status: %v", err)
	}
}

func TestAdminFinanceConcurrentRevocationAndRedemption(t *testing.T) {
	env := openIntegrationStore(t)
	admin := newIntegrationUser(t, env, 0)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	for iteration := 0; iteration < 5; iteration++ {
		user := newIntegrationUser(t, env, 0)
		code := fmt.Sprintf("RACE-REDEEM-%d", iteration)
		var id string
		if err := env.pool.QueryRow(env.ctx, `INSERT INTO redeem_codes(code,amount,max_uses) VALUES($1,3,1) RETURNING id::text`, code).Scan(&id); err != nil {
			t.Fatal(err)
		}
		start := make(chan struct{})
		var revokeErr, redeemErr error
		var workers sync.WaitGroup
		workers.Add(2)
		go func() {
			defer workers.Done()
			<-start
			_, revokeErr = env.store.RevokeAdminRedeemCode(env.ctx, admin.ID, id)
		}()
		go func() {
			defer workers.Done()
			<-start
			_, redeemErr = env.store.Redeem(env.ctx, user.ID, code)
		}()
		close(start)
		workers.Wait()
		if revokeErr != nil {
			t.Fatal(revokeErr)
		}
		var balance float64
		var usedCount, uses, ledgerCount int
		if err := env.pool.QueryRow(env.ctx, `SELECT balance::float8,
 (SELECT used_count FROM redeem_codes WHERE id=$2),
 (SELECT COUNT(*) FROM redeem_code_uses WHERE code_id=$2),
 (SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1) FROM wallets WHERE user_id=$1`, user.ID, id).Scan(&balance, &usedCount, &uses, &ledgerCount); err != nil {
			t.Fatal(err)
		}
		wantUses := 0
		if redeemErr == nil {
			wantUses = 1
		}
		if usedCount != wantUses || uses != wantUses || ledgerCount != wantUses || balance != float64(wantUses)*3 {
			t.Fatalf("inconsistent race result balance=%v used=%d uses=%d ledger=%d", balance, usedCount, uses, ledgerCount)
		}
		if replay, err := env.store.Redeem(env.ctx, user.ID, code); wantUses == 0 && err == nil || wantUses == 1 && (err != nil || !replay.AlreadyRedeemed || replay.Amount != 3) {
			t.Fatalf("revoked code replay did not preserve prior outcome: receipt=%+v err=%v", replay, err)
		}
	}
}

func TestAdminFinanceOrderAndRefundReferences(t *testing.T) {
	env := openIntegrationStore(t)
	admin := newIntegrationUser(t, env, 0)
	user := newIntegrationUser(t, env, 100)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	textMode, _, _, modelID := testCatalogIDs(t, env)
	task, err := env.store.CreateTaskDirect(env.ctx, user.ID, DirectTaskInput{
		DirectRouteRequest: seededDirectRequest(textMode, modelID),
		ClientRequestID:    "finance-order-reference", Title: "账务关联", Prompt: "固定镜头",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := env.store.CancelTask(env.ctx, user.ID, task.Task.ID); err != nil {
		t.Fatal(err)
	}
	ledger, err := env.store.ListAdminCustomerTransactions(env.ctx, admin.ID, user.PublicID, 1, 20)
	if err != nil || ledger.Total != 2 || ledger.Balance != 100 {
		t.Fatalf("ledger=%+v err=%v", ledger, err)
	}
	var net float64
	for _, entry := range ledger.Items {
		if entry.TaskID != task.Task.ID {
			t.Fatalf("ledger type %s lost task association: %q", entry.TypeCode, entry.TaskID)
		}
		net += entry.Amount
	}
	if net != 0 {
		t.Fatalf("charge/refund net=%v", net)
	}
}
