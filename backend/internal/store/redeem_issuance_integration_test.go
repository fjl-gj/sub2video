package store

import (
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"
)

func issuanceInput(id, revision string) RedeemCodeIssue {
	return RedeemCodeIssue{RequestID: id, ExpectedRevision: revision, Amount: 2.5, MaxUses: 2, ExpiresAt: time.Now().Add(time.Hour).UTC(), Label: "同条款合法发放"}
}

func TestRedeemIssuanceConcurrentReplayAndConfirmationIntegration(t *testing.T) {
	env := openIntegrationStoreWithTimeout(t, 120*time.Second)
	admin := invitationTestAdmin(t, env)
	// Historical unversioned audits remain history, not a pending issuance.
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO admin_audit_logs(public_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,'redeem_code.issue','redeem_code','legacy','{"amount":1}')`, NewAuditID(), admin.ID); err != nil {
		t.Fatal(err)
	}
	initial, err := env.store.GetRedeemIssuanceState(env.ctx, admin.ID, "")
	if err != nil || initial.Revision != "0" || initial.Pending != nil {
		t.Fatalf("legacy state=%+v err=%v", initial, err)
	}
	in := issuanceInput("concurrent-issue", "0")
	start := make(chan struct{})
	results := make(chan *IssuedRedeemCode, 4)
	errorsCh := make(chan error, 4)
	var workers sync.WaitGroup
	for range 4 {
		workers.Add(1)
		go func() {
			defer workers.Done()
			<-start
			out, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in)
			results <- out
			errorsCh <- err
		}()
	}
	close(start)
	workers.Wait()
	close(results)
	close(errorsCh)
	for err := range errorsCh {
		if err != nil {
			t.Fatal(err)
		}
	}
	var created *IssuedRedeemCode
	var receipts []*IssuedRedeemCode
	firstCount := 0
	for out := range results {
		receipts = append(receipts, out)
		if !out.AlreadyIssued {
			firstCount++
			created = out
		} else {
			raw, _ := json.Marshal(out)
			if out.Code != "" || strings.Contains(string(raw), `"code":`) {
				t.Fatal("replay returned bearer code")
			}
		}
	}
	if firstCount != 1 || created == nil || created.Code == "" || created.State.Pending == nil {
		t.Fatalf("first issuance count=%d", firstCount)
	}
	for _, out := range receipts {
		if out.RecordID != created.RecordID || out.State.Revision != created.State.Revision {
			t.Fatal("concurrent replay changed issuance")
		}
	}
	changed := in
	changed.Amount++
	if _, err := env.store.IssueRedeemCode(env.ctx, admin.ID, changed); !errors.Is(err, ErrRedeemIssueConflict) {
		t.Fatalf("same key different terms: %v", err)
	}
	secondInput := in
	secondInput.RequestID = "second-issue"
	secondInput.ExpectedRevision = created.State.Revision
	if _, err := env.store.IssueRedeemCode(env.ctx, admin.ID, secondInput); !errors.Is(err, ErrRedeemIssueConflict) {
		t.Fatalf("unresolved issuance did not block another: %v", err)
	}
	confirmed, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: created.State.Revision, Action: "confirm"})
	if err != nil || confirmed.AlreadyResolved || confirmed.State.Pending != nil || confirmed.Resolution != "confirmed" {
		t.Fatalf("confirm=%+v err=%v", confirmed, err)
	}
	if _, err := env.store.IssueRedeemCode(env.ctx, admin.ID, secondInput); !errors.Is(err, ErrRedeemIssueConflict) {
		t.Fatalf("stale revision accepted: %v", err)
	}
	secondInput.ExpectedRevision = confirmed.State.Revision
	second, err := env.store.IssueRedeemCode(env.ctx, admin.ID, secondInput)
	if err != nil || second.RecordID == created.RecordID {
		t.Fatalf("independent equal terms rejected: %+v %v", second, err)
	}
	oldResolve, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: created.State.Revision, Action: "confirm"})
	if err != nil || !oldResolve.AlreadyResolved || oldResolve.State.Revision != second.State.Revision || oldResolve.State.Pending == nil || oldResolve.State.Pending.RequestID != secondInput.RequestID {
		t.Fatalf("old resolve affected new pending: %+v %v", oldResolve, err)
	}
	oldIssue, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in)
	if err != nil || !oldIssue.AlreadyIssued || oldIssue.Resolution != "confirmed" || oldIssue.Code != "" || oldIssue.State.Pending.RequestID != secondInput.RequestID {
		t.Fatalf("old issuance replay=%+v err=%v", oldIssue, err)
	}
	var count int
	var auditText string
	if err := env.pool.QueryRow(env.ctx, `SELECT COUNT(*),COALESCE(string_agg(details::text,''),'') FROM admin_audit_logs WHERE actor_user_id=$1 AND action='redeem_code.issue' AND details ? 'requestId'`, admin.ID).Scan(&count, &auditText); err != nil || count != 2 || strings.Contains(auditText, created.Code) || strings.Contains(auditText, second.Code) {
		t.Fatalf("issuance audit count=%d err=%v", count, err)
	}
	state, err := env.store.GetRedeemIssuanceState(env.ctx, admin.ID, in.RequestID)
	raw, _ := json.Marshal(state)
	if err != nil || state.Request.RecordID != created.RecordID || state.Pending.RecordID != second.RecordID || strings.Contains(string(raw), created.Code) || strings.Contains(string(raw), second.Code) {
		t.Fatalf("unsafe exact state=%s err=%v", raw, err)
	}
}

func TestRedeemIssuanceCancelFenceAndPermissionsIntegration(t *testing.T) {
	env := openIntegrationStoreWithTimeout(t, 120*time.Second)
	admin := invitationTestAdmin(t, env)
	otherAdmin := invitationTestAdmin(t, env)
	user := newIntegrationUser(t, env, 0)
	in := issuanceInput("late-request", "0")
	if _, err := env.store.GetRedeemIssuanceState(env.ctx, user.ID, ""); !errors.Is(err, ErrCustomerForbidden) {
		t.Fatalf("user state access: %v", err)
	}
	if _, err := env.store.IssueRedeemCode(env.ctx, user.ID, in); !errors.Is(err, ErrCustomerForbidden) {
		t.Fatalf("user issue: %v", err)
	}
	if _, err := env.store.ResolveRedeemCodeIssue(env.ctx, user.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: "0", Action: "cancel"}); !errors.Is(err, ErrCustomerForbidden) {
		t.Fatalf("user resolve: %v", err)
	}
	if _, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: "0", Action: "confirm"}); !errors.Is(err, ErrRedeemIssueConflict) {
		t.Fatalf("confirmed absent issuance: %v", err)
	}
	fence, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: "0", Action: "cancel"})
	if err != nil || fence.State.Pending != nil || fence.State.Request != nil || fence.State.Resolution == nil || *fence.State.Resolution != "cancelled" {
		t.Fatalf("absent cancellation fence=%+v err=%v", fence, err)
	}
	if _, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in); !errors.Is(err, ErrRedeemIssueConflict) {
		t.Fatalf("late issue crossed fence: %v", err)
	}
	in.ExpectedRevision = fence.State.Revision
	if _, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in); !errors.Is(err, ErrRedeemIssueConflict) {
		t.Fatalf("cancelled key was recycled: %v", err)
	}
	otherState, err := env.store.GetRedeemIssuanceState(env.ctx, otherAdmin.ID, in.RequestID)
	if err != nil || otherState.Revision != "0" || otherState.Request != nil || otherState.Resolution != nil {
		t.Fatalf("actor state leaked: %+v %v", otherState, err)
	}
	next := in
	next.RequestID = "new-request"
	created, err := env.store.IssueRedeemCode(env.ctx, admin.ID, next)
	if err != nil {
		t.Fatal(err)
	}
	oldResolve, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: "0", Action: "cancel"})
	if err != nil || !oldResolve.AlreadyResolved || oldResolve.State.Pending == nil || oldResolve.State.Pending.RequestID != next.RequestID {
		t.Fatalf("old fence cancelled new request: %+v %v", oldResolve, err)
	}
	if _, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, "unrelated-key", RedeemIssueResolution{ExpectedRevision: created.State.Revision, Action: "cancel"}); !errors.Is(err, ErrRedeemIssueConflict) {
		t.Fatalf("unrelated cancellation cleared pending: %v", err)
	}
	resolved, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, next.RequestID, RedeemIssueResolution{ExpectedRevision: created.State.Revision, Action: "cancel"})
	if err != nil || resolved.State.Pending != nil || resolved.State.Request == nil || resolved.Resolution != "cancelled" {
		t.Fatalf("issued cancellation=%+v err=%v", resolved, err)
	}
	var revoked bool
	if err := env.pool.QueryRow(env.ctx, `SELECT revoked_at IS NOT NULL FROM redeem_codes WHERE id=$1`, created.RecordID).Scan(&revoked); err != nil || !revoked {
		t.Fatalf("cancel left code active: %v", err)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET status='frozen' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.GetRedeemIssuanceState(env.ctx, admin.ID, next.RequestID); !errors.Is(err, ErrCustomerForbidden) {
		t.Fatalf("frozen state access: %v", err)
	}
	if _, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, next.RequestID, RedeemIssueResolution{ExpectedRevision: created.State.Revision, Action: "cancel"}); !errors.Is(err, ErrCustomerForbidden) {
		t.Fatalf("frozen resolve replay: %v", err)
	}
}

func TestRedeemIssuanceAuditFailureRollsBackIntegration(t *testing.T) {
	env := openIntegrationStoreWithTimeout(t, 120*time.Second)
	admin := invitationTestAdmin(t, env)
	in := issuanceInput("audit-rollback", "0")
	if _, err := env.pool.Exec(env.ctx, `CREATE FUNCTION fail_issuance_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='redeem_code.issue' THEN RAISE EXCEPTION 'isolated issuance audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_issuance_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION fail_issuance_audit()`); err != nil {
		t.Fatal(err)
	}
	var before int
	if err := env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM redeem_codes`).Scan(&before); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in); err == nil {
		t.Fatal("unaudited issuance committed")
	}
	var after int
	if err := env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM redeem_codes`).Scan(&after); err != nil || after != before {
		t.Fatalf("failed issuance left a code: before=%d after=%d err=%v", before, after, err)
	}
	state, err := env.store.GetRedeemIssuanceState(env.ctx, admin.ID, in.RequestID)
	if err != nil || state.Revision != "0" || state.Request != nil {
		t.Fatalf("failed issuance advanced state: %+v %v", state, err)
	}
	if _, err := env.pool.Exec(env.ctx, `DROP TRIGGER fail_issuance_audit ON admin_audit_logs`); err != nil {
		t.Fatal(err)
	}
	issued, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.pool.Exec(env.ctx, `CREATE OR REPLACE FUNCTION fail_issuance_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='redeem_code.issue.resolve' THEN RAISE EXCEPTION 'isolated resolve audit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_issuance_audit BEFORE INSERT ON admin_audit_logs FOR EACH ROW EXECUTE FUNCTION fail_issuance_audit()`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: issued.State.Revision, Action: "cancel"}); err == nil {
		t.Fatal("unaudited resolve committed")
	}
	var revoked bool
	var revokeAudits int
	if err := env.pool.QueryRow(env.ctx, `SELECT revoked_at IS NOT NULL,(SELECT COUNT(*) FROM admin_audit_logs WHERE action='redeem_code.revoke' AND target_id=$1) FROM redeem_codes WHERE id=$1::bigint`, issued.RecordID).Scan(&revoked, &revokeAudits); err != nil || revoked || revokeAudits != 0 {
		t.Fatalf("resolve failed to roll back stop: revoked=%v audits=%d err=%v", revoked, revokeAudits, err)
	}
	state, err = env.store.GetRedeemIssuanceState(env.ctx, admin.ID, in.RequestID)
	if err != nil || state.Revision != issued.State.Revision || state.Pending == nil {
		t.Fatalf("failed resolve changed state: %+v %v", state, err)
	}
	if _, err := env.pool.Exec(env.ctx, `DROP TRIGGER fail_issuance_audit ON admin_audit_logs`); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.ResolveRedeemCodeIssue(env.ctx, admin.ID, in.RequestID, RedeemIssueResolution{ExpectedRevision: issued.State.Revision, Action: "cancel"}); err != nil {
		t.Fatal(err)
	}
}

func TestRedeemIssuanceExpiredReplayIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin := invitationTestAdmin(t, env)
	in := issuanceInput("expires-after-commit", "0")
	in.ExpiresAt = time.Now().Add(3 * time.Second).UTC()
	issued, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in)
	if err != nil {
		t.Fatal(err)
	}
	if remaining := time.Until(in.ExpiresAt); remaining > 0 {
		time.Sleep(remaining + time.Millisecond)
	}
	replayed, err := env.store.IssueRedeemCode(env.ctx, admin.ID, in)
	if err != nil || !replayed.AlreadyIssued || replayed.RecordID != issued.RecordID || replayed.Code != "" {
		t.Fatalf("expired committed request cannot replay: %+v %v", replayed, err)
	}
}
