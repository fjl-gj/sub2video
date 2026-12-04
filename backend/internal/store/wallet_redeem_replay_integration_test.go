package store

import (
	"errors"
	"strings"
	"testing"
)

func TestWalletRedeemReplayIntegration(t *testing.T) {
	env := openIntegrationStore(t)
	seed := func(code string) {
		t.Helper()
		if _, err := env.pool.Exec(env.ctx, `INSERT INTO redeem_codes(code,amount,label,max_uses,expires_at) VALUES($1,12.5,'Replay test',1,NOW()+INTERVAL '1 hour')`, code); err != nil {
			t.Fatal(err)
		}
	}
	type state struct {
		balance                          float64
		version, ledger, uses, usedCount int
	}
	read := func(userID int64, code string) state {
		t.Helper()
		var got state
		if err := env.pool.QueryRow(env.ctx, `SELECT w.balance::float8,w.version,
(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1 AND type='redeem' AND ref_id=$2),
(SELECT COUNT(*) FROM redeem_code_uses WHERE user_id=$1 AND code_id=c.id),c.used_count
FROM wallets w CROSS JOIN redeem_codes c WHERE w.user_id=$1 AND c.code=$2`, userID, code).Scan(&got.balance, &got.version, &got.ledger, &got.uses, &got.usedCount); err != nil {
			t.Fatal(err)
		}
		return got
	}
	t.Run("lost response returns original receipt and current balance after code changes", func(t *testing.T) {
		user := newIntegrationUser(t, env, 20)
		const code = "REPLAY-ORIGINAL"
		seed(code)
		first, err := env.store.Redeem(env.ctx, user.ID, "  "+strings.ToLower(code)+"  ")
		if err != nil || first.Amount != 12.5 || first.Balance != 32.5 || first.LedgerID == "" || first.AlreadyRedeemed {
			t.Fatalf("first receipt=%+v err=%v", first, err)
		}
		// Later spending and code administration cannot rewrite the receipt.
		if _, err := env.pool.Exec(env.ctx, `UPDATE wallets SET balance=30,version=version+1 WHERE user_id=$1`, user.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(env.ctx, `UPDATE redeem_codes SET amount=99,revoked_at=NOW(),expires_at=NOW()-INTERVAL '1 day' WHERE code=$1`, code); err != nil {
			t.Fatal(err)
		}
		before := read(user.ID, code)
		for i := 0; i < 2; i++ {
			again, err := env.store.Redeem(env.ctx, user.ID, code)
			if err != nil || again.Amount != first.Amount || again.LedgerID != first.LedgerID || again.Balance != 30 || !again.AlreadyRedeemed {
				t.Fatalf("replay receipt=%+v err=%v", again, err)
			}
			if got := read(user.ID, code); got != before || got.ledger != 1 || got.uses != 1 || got.usedCount != 1 {
				t.Fatalf("replay changed accounting: before=%+v after=%+v", before, got)
			}
		}
		other := newIntegrationUser(t, env, 0)
		if _, err := env.store.Redeem(env.ctx, other.ID, code); !errors.Is(err, ErrRedeemUnavailable) {
			t.Fatalf("another user cannot recover someone else's receipt: %v", err)
		}
	})
	t.Run("first redemption still enforces availability and capacity", func(t *testing.T) {
		for _, tc := range []struct {
			name, update string
			want         error
		}{
			{"expired", `expires_at=NOW()-INTERVAL '1 day'`, ErrRedeemUnavailable},
			{"revoked", `revoked_at=NOW()`, ErrRedeemUnavailable},
			{"exhausted", `used_count=1`, ErrRedeemLimitReached},
		} {
			t.Run(tc.name, func(t *testing.T) {
				user := newIntegrationUser(t, env, 0)
				code := "REPLAY-GATE-" + strings.ToUpper(tc.name)
				seed(code)
				if _, err := env.pool.Exec(env.ctx, `UPDATE redeem_codes SET `+tc.update+` WHERE code=$1`, code); err != nil {
					t.Fatal(err)
				}
				before := read(user.ID, code)
				if _, err := env.store.Redeem(env.ctx, user.ID, code); !errors.Is(err, tc.want) {
					t.Fatalf("expected %v, got %v", tc.want, err)
				}
				if got := read(user.ID, code); got != before {
					t.Fatalf("rejection changed accounting: before=%+v after=%+v", before, got)
				}
			})
		}
	})
	t.Run("concurrent same user requests credit exactly once", func(t *testing.T) {
		user := newIntegrationUser(t, env, 0)
		const code = "REPLAY-CONCURRENT"
		seed(code)
		start := make(chan struct{})
		type outcome struct {
			result *RedeemResult
			err    error
		}
		out := make(chan outcome, 6)
		for i := 0; i < cap(out); i++ {
			go func() {
				<-start
				result, err := env.store.Redeem(env.ctx, user.ID, code)
				out <- outcome{result, err}
			}()
		}
		close(start)
		firstCount, ledgerID := 0, ""
		for i := 0; i < cap(out); i++ {
			got := <-out
			if got.err != nil || got.result == nil {
				t.Fatalf("concurrent redemption: %v", got.err)
			}
			if !got.result.AlreadyRedeemed {
				firstCount++
			}
			if ledgerID == "" {
				ledgerID = got.result.LedgerID
			}
			if got.result.LedgerID != ledgerID || got.result.Amount != 12.5 || got.result.Balance != 12.5 {
				t.Fatalf("receipt differs: %+v", got.result)
			}
		}
		got := read(user.ID, code)
		if firstCount != 1 || got.balance != 12.5 || got.ledger != 1 || got.uses != 1 || got.usedCount != 1 {
			t.Fatalf("first=%d state=%+v", firstCount, got)
		}
	})
	t.Run("missing historical ledger fails closed", func(t *testing.T) {
		user := newIntegrationUser(t, env, 0)
		const code = "REPLAY-MISSING-LEDGER"
		seed(code)
		first, err := env.store.Redeem(env.ctx, user.ID, code)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := env.pool.Exec(env.ctx, `DELETE FROM wallet_ledger WHERE public_id=$1`, first.LedgerID); err != nil {
			t.Fatal(err)
		}
		before := read(user.ID, code)
		if result, err := env.store.Redeem(env.ctx, user.ID, code); err == nil || result != nil || errors.Is(err, ErrRedeemUnavailable) || errors.Is(err, ErrRedeemLimitReached) {
			t.Fatalf("missing receipt must be an internal failure: result=%+v err=%v", result, err)
		}
		if got := read(user.ID, code); got != before {
			t.Fatalf("missing receipt changed accounting: before=%+v after=%+v", before, got)
		}
	})
}
