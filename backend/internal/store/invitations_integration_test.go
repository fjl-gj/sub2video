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

func invitationTestAdmin(t *testing.T, env *integrationStore) *User {
	t.Helper()
	user := newIntegrationUser(t, env, 0)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET role='admin' WHERE id=$1`, user.ID); err != nil {
		t.Fatal(err)
	}
	user.Role = "admin"
	return user
}

func invitationTestIssue(t *testing.T, env *integrationStore, admin *User, credit float64, uses int) *IssuedInvitation {
	t.Helper()
	code, err := env.store.IssueInvitation(env.ctx, admin.ID, InvitationIssue{Label: "Beta", Credit: credit, MaxUses: uses, ExpiresAt: time.Now().Add(24 * time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	return code
}

func invitationTestRegister(env *integrationStore, email, code string) (*User, error) {
	return env.store.RegisterWithInvitation(env.ctx, email, "unused-test-password", "Beta Creator", "Beta", code, false)
}

func invitationTestSetting(t *testing.T, env *integrationStore, key, value string) {
	t.Helper()
	if _, err := env.pool.Exec(env.ctx, `INSERT INTO settings(key,value) VALUES($1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value`, key, value); err != nil {
		t.Fatal(err)
	}
}

func TestInvitationRegistrationAtomicCreditAndRawCodeIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin := invitationTestAdmin(t, env)
	policy, err := env.store.GetInvitationPolicy(env.ctx)
	if err != nil || policy.Required || policy.UserInvitesEnabled || policy.UserInviteCredit != 0 || policy.UserInviteLimit != 3 || policy.UserInviteDays != 7 {
		t.Fatalf("migration changed default registration: %+v %v", policy, err)
	}
	invitationTestSetting(t, env, "initial_balance", "99")
	code := invitationTestIssue(t, env, admin, 12.34, 1)
	var hash, mask string
	if err := env.pool.QueryRow(env.ctx, `SELECT code_hash,masked_code FROM invite_codes WHERE public_id=$1`, code.Invitation.ID).Scan(&hash, &mask); err != nil {
		t.Fatal(err)
	}
	expected, _ := inviteHash(code.Code)
	if hash != expected || hash == code.Code || mask == code.Code {
		t.Fatal("raw invitation was persisted")
	}
	if err := env.store.ValidateRegistrationInvitation(env.ctx, "beta@example.com", code.Code); err != nil {
		t.Fatalf("validation: %v", err)
	}
	user, err := env.store.RegisterWithInvitation(env.ctx, "  Beta@Example.COM ", "unused-test-password", "Beta", "Beta", code.Code, true)
	if err != nil || user.Email != "beta@example.com" || user.EmailVerifiedAt == nil {
		t.Fatalf("registration: %+v %v", user, err)
	}
	var balance, amount float64
	var workspaces, drafts, projects, ledger, uses, used int
	var ledgerType, refType, refID string
	err = env.pool.QueryRow(env.ctx, `SELECT (SELECT balance::float8 FROM wallets WHERE user_id=$1),(SELECT COUNT(*) FROM workspaces WHERE user_id=$1),(SELECT COUNT(*) FROM user_drafts WHERE user_id=$1 AND current_project_public_id IS NOT NULL),(SELECT COUNT(*) FROM projects WHERE user_id=$1 AND is_default),(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1),(SELECT COUNT(*) FROM invite_code_uses WHERE user_id=$1),(SELECT used_count FROM invite_codes WHERE public_id=$2)`, user.ID, code.Invitation.ID).Scan(&balance, &workspaces, &drafts, &projects, &ledger, &uses, &used)
	if err != nil || balance != 12.34 || workspaces != 1 || drafts != 1 || projects != 1 || ledger != 1 || uses != 1 || used != 1 {
		t.Fatalf("atomic registration: balance=%v deps=%v/%v/%v ledger=%v uses=%v/%v err=%v", balance, workspaces, drafts, projects, ledger, uses, used, err)
	}
	if err := env.pool.QueryRow(env.ctx, `SELECT type,amount::float8,ref_type,ref_id FROM wallet_ledger WHERE user_id=$1`, user.ID).Scan(&ledgerType, &amount, &refType, &refID); err != nil || ledgerType != "invite_credit" || amount != balance || refType != "invitation" || refID != code.Invitation.ID {
		t.Fatalf("credit audit: %s %v %s %s %v", ledgerType, amount, refType, refID, err)
	}
	list, err := env.store.ListInvitations(env.ctx, admin.ID, true, 1, 20)
	raw, _ := json.Marshal(list)
	if err != nil || strings.Contains(string(raw), code.Code) || strings.Contains(string(raw), hash) || list.Total != 1 || list.Items[0].Status != "exhausted" {
		t.Fatalf("safe list: %s %v", raw, err)
	}
	zero := invitationTestIssue(t, env, admin, 0, 1)
	zeroUser, err := invitationTestRegister(env, "zero@example.com", zero.Code)
	if err != nil {
		t.Fatal(err)
	}
	if err := env.pool.QueryRow(env.ctx, `SELECT balance::float8,(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1) FROM wallets WHERE user_id=$1`, zeroUser.ID).Scan(&balance, &ledger); err != nil || balance != 0 || ledger != 0 {
		t.Fatalf("zero invite must replace initial balance: %v %v %v", balance, ledger, err)
	}
	openUser, err := invitationTestRegister(env, "open@example.com", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := env.pool.QueryRow(env.ctx, `SELECT balance::float8 FROM wallets WHERE user_id=$1`, openUser.ID).Scan(&balance); err != nil || balance != 99 {
		t.Fatalf("normal registration changed: %v %v", balance, err)
	}
}

func TestInvitationGatesAndFailuresDoNotConsumeIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin := invitationTestAdmin(t, env)
	code, err := env.store.IssueInvitation(env.ctx, admin.ID, InvitationIssue{Email: "target@example.com", Credit: 1, MaxUses: 2, ExpiresAt: time.Now().Add(time.Hour)})
	if err != nil {
		t.Fatal(err)
	}
	for _, validate := range []bool{true, false} {
		var err error
		if validate {
			err = env.store.ValidateRegistrationInvitation(env.ctx, "other@example.com", code.Code)
		} else {
			_, err = invitationTestRegister(env, "other@example.com", code.Code)
		}
		if !errors.Is(err, ErrInviteInvalid) {
			t.Fatalf("bound email not enforced: %v", err)
		}
	}
	if _, err := invitationTestRegister(env, "badcode@example.com", "invalid"); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("optional provided code ignored: %v", err)
	}
	invitationTestSetting(t, env, "invite_required", "true")
	if _, err := invitationTestRegister(env, "required@example.com", ""); !errors.Is(err, ErrInviteRequired) {
		t.Fatalf("required bypass: %v", err)
	}
	invitationTestSetting(t, env, "registration_enabled", "false")
	if _, err := invitationTestRegister(env, "target@example.com", code.Code); !errors.Is(err, ErrInviteRegistrationClosed) {
		t.Fatalf("invite bypassed closed registration: %v", err)
	}
	if err := env.store.ValidateRegistrationInvitation(env.ctx, "target@example.com", code.Code); !errors.Is(err, ErrInviteRegistrationClosed) {
		t.Fatalf("verification bypassed closed registration: %v", err)
	}
	invitationTestSetting(t, env, "registration_enabled", "true")
	if _, err := invitationTestRegister(env, "target@example.com", code.Code); err != nil {
		t.Fatal(err)
	}
	if _, err := invitationTestRegister(env, "target@example.com", code.Code); !errors.Is(err, ErrInviteEmailExists) {
		t.Fatalf("duplicate email: %v", err)
	}
	var count int
	if err := env.pool.QueryRow(env.ctx, `SELECT used_count FROM invite_codes WHERE public_id=$1`, code.Invitation.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("failed registration burned code: %d %v", count, err)
	}
	if err := env.store.RevokeInvitation(env.ctx, admin.ID, code.Invitation.ID, true); err != nil {
		t.Fatal(err)
	}
	if err := env.store.ValidateRegistrationInvitation(env.ctx, "target@example.com", code.Code); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("revoked accepted: %v", err)
	}
	expired := invitationTestIssue(t, env, admin, 0, 1)
	if _, err := env.pool.Exec(env.ctx, `UPDATE invite_codes SET expires_at=clock_timestamp()-INTERVAL '1 second' WHERE public_id=$1`, expired.Invitation.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := invitationTestRegister(env, "expired@example.com", expired.Code); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("expired accepted: %v", err)
	}
	ownerFrozen := invitationTestIssue(t, env, admin, 0, 1)
	if _, err := env.pool.Exec(env.ctx, `UPDATE users SET status='disabled' WHERE id=$1`, admin.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := invitationTestRegister(env, "owner-frozen@example.com", ownerFrozen.Code); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("frozen owner accepted: %v", err)
	}
}

func TestInvitationConcurrentOneUseAndDuplicateEmailIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin := invitationTestAdmin(t, env)
	code := invitationTestIssue(t, env, admin, 2, 1)
	results := make(chan error, 8)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, err := invitationTestRegister(env, fmt.Sprintf("concurrent-%d@example.com", i), code.Code)
			results <- err
		}(i)
	}
	wg.Wait()
	close(results)
	passed := 0
	for err := range results {
		if err == nil {
			passed++
		} else if !errors.Is(err, ErrInviteInvalid) {
			t.Fatal(err)
		}
	}
	if passed != 1 {
		t.Fatalf("one-use accepted %d registrations", passed)
	}
	// Different owners/codes exercise the database email uniqueness race, rather
	// than relying on the per-owner invitation serialization.
	admin2 := invitationTestAdmin(t, env)
	codes := []*IssuedInvitation{invitationTestIssue(t, env, admin, 1, 1), invitationTestIssue(t, env, admin2, 1, 1)}
	results = make(chan error, 2)
	for _, code := range codes {
		wg.Add(1)
		go func(code string) {
			defer wg.Done()
			_, err := invitationTestRegister(env, "same-email@example.com", code)
			results <- err
		}(code.Code)
	}
	wg.Wait()
	close(results)
	passed, duplicates := 0, 0
	for err := range results {
		if err == nil {
			passed++
		} else if errors.Is(err, ErrInviteEmailExists) {
			duplicates++
		} else {
			t.Fatal(err)
		}
	}
	var used int
	if err := env.pool.QueryRow(env.ctx, `SELECT SUM(used_count) FROM invite_codes WHERE public_id=ANY($1)`, []string{codes[0].Invitation.ID, codes[1].Invitation.ID}).Scan(&used); err != nil || passed != 1 || duplicates != 1 || used != 1 {
		t.Fatalf("duplicate race burned a code: passed=%d duplicates=%d used=%d err=%v", passed, duplicates, used, err)
	}
}

func TestInvitationPersonalQuotaPolicyAndPrivacyIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin, owner, other := invitationTestAdmin(t, env), newIntegrationUser(t, env, 0), newIntegrationUser(t, env, 0)
	if _, err := env.store.IssuePersonalInvitation(env.ctx, owner.ID, InvitationIssue{}); !errors.Is(err, ErrInviteDisabled) {
		t.Fatalf("personal invites enabled by default: %v", err)
	}
	policy := InvitationPolicy{Required: true, UserInvitesEnabled: true, UserInviteLimit: 2, UserInviteCredit: 3, UserInviteDays: 7}
	if err := env.store.SaveInvitationPolicy(env.ctx, owner.ID, policy); !errors.Is(err, ErrInviteForbidden) {
		t.Fatalf("ordinary owner changed policy: %v", err)
	}
	if err := env.store.SaveInvitationPolicy(env.ctx, admin.ID, policy); err != nil {
		t.Fatal(err)
	}
	code, err := env.store.IssuePersonalInvitation(env.ctx, owner.ID, InvitationIssue{MaxUses: 100, Credit: 10000, ExpiresAt: time.Now().Add(90 * 24 * time.Hour)})
	if err != nil || code.Invitation.MaxUses != 1 || code.Invitation.Credit != 3 || time.Until(code.Invitation.ExpiresAt) > 7*24*time.Hour+time.Second {
		t.Fatalf("client controlled terms: %+v %v", code, err)
	}
	spare, err := env.store.IssuePersonalInvitation(env.ctx, owner.ID, InvitationIssue{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.IssuePersonalInvitation(env.ctx, owner.ID, InvitationIssue{}); !errors.Is(err, ErrInviteLimit) {
		t.Fatalf("reservations ignored: %v", err)
	}
	if err := env.store.RevokeInvitation(env.ctx, other.ID, spare.Invitation.ID, false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign revoke allowed: %v", err)
	}
	if err := env.store.RevokeInvitation(env.ctx, owner.ID, spare.Invitation.ID, false); err != nil {
		t.Fatal(err)
	}
	released, err := env.store.IssuePersonalInvitation(env.ctx, owner.ID, InvitationIssue{})
	if err != nil {
		t.Fatalf("unused revoke did not release quota: %v", err)
	}
	policy.UserInviteLimit, policy.UserInviteCredit = 1, 1
	if err := env.store.SaveInvitationPolicy(env.ctx, admin.ID, policy); err != nil {
		t.Fatal(err)
	}
	user, err := env.store.RegisterWithInvitation(env.ctx, "friend@example.com", "unused-test-password", "friend@example.com", "Friend", code.Code, false)
	if err != nil {
		t.Fatal(err)
	}
	var balance float64
	if err := env.pool.QueryRow(env.ctx, `SELECT balance::float8 FROM wallets WHERE user_id=$1`, user.ID).Scan(&balance); err != nil || balance != 1 {
		t.Fatalf("old invitation escaped current credit cap: %v %v", balance, err)
	}
	if _, err := invitationTestRegister(env, "over-limit@example.com", released.Code); !errors.Is(err, ErrInviteLimit) {
		t.Fatalf("old reservation escaped reduced quota: %v", err)
	}
	history, err := env.store.ListInvitationUses(env.ctx, owner.ID, code.Invitation.ID, false, 1, 20)
	raw, _ := json.Marshal(history)
	if err != nil || history.Total != 1 || strings.Contains(string(raw), user.Email) || history.Items[0].Email != "" || history.Items[0].MaskedEmail != "f***@example.com" {
		t.Fatalf("ordinary owner received full email: %s %v", raw, err)
	}
	adminHistory, err := env.store.ListInvitationUses(env.ctx, admin.ID, code.Invitation.ID, true, 1, 20)
	if err != nil || adminHistory.Items[0].Email != user.Email {
		t.Fatalf("admin history: %+v %v", adminHistory, err)
	}
	if _, err := env.store.ListInvitationUses(env.ctx, other.ID, code.Invitation.ID, false, 1, 20); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign history allowed: %v", err)
	}
	list, err := env.store.ListInvitations(env.ctx, owner.ID, false, 1, 20)
	if err != nil || list.Quota.Used != 1 || list.Quota.AvailableToIssue != 0 {
		t.Fatalf("quota accounting: %+v %v", list, err)
	}
	for _, item := range list.Items {
		if item.Credit != 1 || item.IssuedCredit != 3 || item.EffectiveCredit != 1 || item.OwnerID != owner.PublicID {
			t.Fatalf("effective/list scope mismatch: %+v", item)
		}
	}
	policy.UserInvitesEnabled = false
	if err := env.store.SaveInvitationPolicy(env.ctx, admin.ID, policy); err != nil {
		t.Fatal(err)
	}
	if _, err := invitationTestRegister(env, "disabled@example.com", released.Code); !errors.Is(err, ErrInviteDisabled) {
		t.Fatalf("old code escaped disabled policy: %v", err)
	}
	// A used code remains budgeted even if revoked later.
	if err := env.store.RevokeInvitation(env.ctx, owner.ID, code.Invitation.ID, false); err != nil {
		t.Fatal(err)
	}
	list, err = env.store.ListInvitations(env.ctx, owner.ID, false, 1, 20)
	if err != nil || list.Quota.Used != 1 {
		t.Fatalf("revoking used code restored consumed quota: %+v %v", list, err)
	}
}

func TestInvitationPersonalConcurrentIssueAndExpiryReleaseIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin, owner := invitationTestAdmin(t, env), newIntegrationUser(t, env, 0)
	if err := env.store.SaveInvitationPolicy(env.ctx, admin.ID, InvitationPolicy{UserInvitesEnabled: true, UserInviteLimit: 1, UserInviteDays: 7}); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan error, 6)
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := env.store.IssuePersonalInvitation(env.ctx, owner.ID, InvitationIssue{})
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	passed := 0
	for err := range results {
		if err == nil {
			passed++
		} else if !errors.Is(err, ErrInviteLimit) {
			t.Fatal(err)
		}
	}
	if passed != 1 {
		t.Fatalf("reservation race issued %d codes", passed)
	}
	if _, err := env.pool.Exec(env.ctx, `UPDATE invite_codes SET expires_at=clock_timestamp()-INTERVAL '1 second' WHERE owner_user_id=$1`, owner.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := env.store.IssuePersonalInvitation(env.ctx, owner.ID, InvitationIssue{}); err != nil {
		t.Fatalf("expired unused code did not release quota: %v", err)
	}
}

func TestInvitationFailureAfterAccountCreationRollsBackIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin := invitationTestAdmin(t, env)
	code := invitationTestIssue(t, env, admin, 1, 1)
	// Rejecting the final ledger insert proves all earlier writes roll back:
	// user/workspace/wallet/draft/project/use/count are one atomic operation.
	if _, err := env.pool.Exec(env.ctx, `CREATE FUNCTION fail_invite_credit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='invite_credit' THEN RAISE EXCEPTION 'forced invitation credit failure'; END IF; RETURN NEW; END $$; CREATE TRIGGER fail_invite_credit BEFORE INSERT ON wallet_ledger FOR EACH ROW EXECUTE FUNCTION fail_invite_credit()`); err != nil {
		t.Fatal(err)
	}
	if _, err := invitationTestRegister(env, "rollback@example.com", code.Code); err == nil {
		t.Fatal("forced ledger failure was ignored")
	}
	var users, uses, used int
	if err := env.pool.QueryRow(env.ctx, `SELECT (SELECT COUNT(*) FROM users WHERE email='rollback@example.com'),(SELECT COUNT(*) FROM invite_code_uses WHERE invite_id=i.id),used_count FROM invite_codes i WHERE public_id=$1`, code.Invitation.ID).Scan(&users, &uses, &used); err != nil || users != 0 || uses != 0 || used != 0 {
		t.Fatalf("failed atomic registration left writes: users=%d uses=%d count=%d %v", users, uses, used, err)
	}
	if _, err := env.pool.Exec(env.ctx, `DROP TRIGGER fail_invite_credit ON wallet_ledger; DROP FUNCTION fail_invite_credit()`); err != nil {
		t.Fatal(err)
	}
	if _, err := invitationTestRegister(env, "rollback@example.com", code.Code); err != nil {
		t.Fatalf("rolled back code could not be reused: %v", err)
	}
}
