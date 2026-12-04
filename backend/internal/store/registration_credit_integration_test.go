package store

import (
	"errors"
	"testing"
)

func TestRegistrationInitialCreditLedgerIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	admin := invitationTestAdmin(t, env)
	invitationTestSetting(t, env, "initial_balance", "12.34")
	user, err := invitationTestRegister(env, "initial-credit@example.com", "")
	if err != nil {
		t.Fatal(err)
	}
	ledger, err := env.store.ListAdminCustomerTransactions(env.ctx, admin.ID, user.PublicID, 1, 20)
	if err != nil || ledger.Balance != 12.34 || ledger.Total != 1 || len(ledger.Items) != 1 {
		t.Fatalf("initial balance must have one matching entry: ledger=%+v err=%v", ledger, err)
	}
	entry := ledger.Items[0]
	if entry.TypeCode != "registration_credit" || entry.Type != "注册初始额度" || entry.Amount != ledger.Balance || entry.BalanceAfter != ledger.Balance || entry.RefType != "registration" || entry.RefID != user.PublicID {
		t.Fatalf("registration credit provenance lost: %+v", entry)
	}
	clientLedger, total, err := env.store.ListLedger(env.ctx, user.ID, 1, 10)
	if err != nil || total != 1 || len(clientLedger) != 1 || clientLedger[0].Type != "注册初始额度" {
		t.Fatalf("client ledger does not explain initial balance: entries=%+v total=%d err=%v", clientLedger, total, err)
	}
	if _, err := invitationTestRegister(env, user.Email, ""); !errors.Is(err, ErrInviteEmailExists) {
		t.Fatalf("duplicate registration error=%v", err)
	}
	var count int
	if err := env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1`, user.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("duplicate registration changed credit history: count=%d err=%v", count, err)
	}

	invitationTestSetting(t, env, "initial_balance", "0")
	zeroUser, err := invitationTestRegister(env, "zero-initial-credit@example.com", "")
	if err != nil {
		t.Fatal(err)
	}
	zeroLedger, err := env.store.ListAdminCustomerTransactions(env.ctx, admin.ID, zeroUser.PublicID, 1, 20)
	if err != nil || zeroLedger.Balance != 0 || zeroLedger.Total != 0 {
		t.Fatalf("zero initial balance created a credit: ledger=%+v err=%v", zeroLedger, err)
	}
}

func TestRegistrationInitialCreditFailureRollsBackIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	invitationTestSetting(t, env, "initial_balance", "5")
	if _, err := env.pool.Exec(env.ctx, `CREATE FUNCTION fail_registration_credit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type='registration_credit' THEN RAISE EXCEPTION 'forced initial credit failure'; END IF; RETURN NEW; END $$;
CREATE TRIGGER fail_registration_credit BEFORE INSERT ON wallet_ledger FOR EACH ROW EXECUTE FUNCTION fail_registration_credit()`); err != nil {
		t.Fatal(err)
	}
	if _, err := invitationTestRegister(env, "initial-rollback@example.com", ""); err == nil {
		t.Fatal("registration committed without its initial credit entry")
	}
	var users int
	if err := env.pool.QueryRow(env.ctx, `SELECT COUNT(*) FROM users WHERE email='initial-rollback@example.com'`).Scan(&users); err != nil || users != 0 {
		t.Fatalf("failed initial credit left an account: users=%d err=%v", users, err)
	}
	if _, err := env.pool.Exec(env.ctx, `DROP TRIGGER fail_registration_credit ON wallet_ledger; DROP FUNCTION fail_registration_credit()`); err != nil {
		t.Fatal(err)
	}
	user, err := invitationTestRegister(env, "initial-rollback@example.com", "")
	if err != nil {
		t.Fatalf("retry after ledger recovery failed: %v", err)
	}
	var balance, credit float64
	var entries int
	if err := env.pool.QueryRow(env.ctx, `SELECT balance::float8,(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1),(SELECT SUM(amount)::float8 FROM wallet_ledger WHERE user_id=$1) FROM wallets WHERE user_id=$1`, user.ID).Scan(&balance, &entries, &credit); err != nil || balance != 5 || entries != 1 || credit != balance {
		t.Fatalf("retried registration has inconsistent credit: balance=%v entries=%d credit=%v err=%v", balance, entries, credit, err)
	}
}
