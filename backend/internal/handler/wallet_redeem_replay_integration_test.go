package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/sbu2video/backend/internal/auth"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/server"
)

func TestWalletRedeemReplayHTTPIntegration(t *testing.T) {
	st := deliveryIntegrationStore(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	cfg := config.Config{JWTSecret: "wallet-replay-isolated-test", CORSOrigin: "*", AccessTokenTTL: time.Hour}
	user, err := st.CreateUserWithWallet(ctx, "creator@wallet-replay.test", "unused", "Creator", "Replay", 20)
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateUserWithWallet(ctx, "other@wallet-replay.test", "unused", "Other", "Replay", 0)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `INSERT INTO redeem_codes(code,amount,max_uses,expires_at) VALUES('HTTP-REPLAY',12.5,1,NOW()+INTERVAL '1 hour')`); err != nil {
		t.Fatal(err)
	}
	router := server.NewRouter(cfg, st, auth.NewService(st, cfg), nil)
	token := deliveryTestToken(t, user, cfg.JWTSecret)
	const path = "/api/v1/client/wallet/redeem"
	type receipt struct {
		Credited        float64 `json:"credited"`
		LedgerID        string  `json:"ledgerId"`
		AlreadyRedeemed *bool   `json:"alreadyRedeemed"`
		Wallet          struct {
			Balance float64 `json:"balance"`
		} `json:"wallet"`
	}
	firstResponse := managementRequest(t, router, http.MethodPost, path, token, map[string]any{"code": " http-replay "})
	var first receipt
	if err := json.Unmarshal(firstResponse.Body.Bytes(), &first); err != nil || firstResponse.Code != http.StatusOK || first.Credited != 12.5 || first.Wallet.Balance != 32.5 || first.LedgerID == "" || first.AlreadyRedeemed == nil || *first.AlreadyRedeemed {
		t.Fatalf("first response=%d %s err=%v", firstResponse.Code, firstResponse.Body, err)
	}
	t.Run("replay returns original receipt and refreshed balance", func(t *testing.T) {
		if _, err := st.Pool.Exec(ctx, `UPDATE wallets SET balance=24,version=version+1 WHERE user_id=$1`, user.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := st.Pool.Exec(ctx, `UPDATE redeem_codes SET amount=99,revoked_at=NOW(),expires_at=NOW()-INTERVAL '1 day' WHERE code='HTTP-REPLAY'`); err != nil {
			t.Fatal(err)
		}
		response := managementRequest(t, router, http.MethodPost, path, token, map[string]any{"code": "HTTP-REPLAY"})
		var again receipt
		if err := json.Unmarshal(response.Body.Bytes(), &again); err != nil || response.Code != http.StatusOK || again.Credited != 12.5 || again.LedgerID != first.LedgerID || again.Wallet.Balance != 24 || again.AlreadyRedeemed == nil || !*again.AlreadyRedeemed {
			t.Fatalf("replay response=%d %s err=%v", response.Code, response.Body, err)
		}
		var count, uses int
		if err := st.Pool.QueryRow(ctx, `SELECT (SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1 AND type='redeem'),(SELECT used_count FROM redeem_codes WHERE code='HTTP-REPLAY')`, user.ID).Scan(&count, &uses); err != nil || count != 1 || uses != 1 {
			t.Fatalf("replay ledger=%d used_count=%d err=%v", count, uses, err)
		}
	})
	t.Run("unredeemed invalid codes remain input errors", func(t *testing.T) {
		otherToken := deliveryTestToken(t, other, cfg.JWTSecret)
		for _, code := range []string{"HTTP-REPLAY", "DOES-NOT-EXIST"} {
			response := managementRequest(t, router, http.MethodPost, path, otherToken, map[string]any{"code": code})
			if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "INVALID_REDEEM_CODE") {
				t.Fatalf("invalid input=%d %s", response.Code, response.Body)
			}
		}
	})
	t.Run("missing original ledger returns generic internal failure without credit", func(t *testing.T) {
		if _, err := st.Pool.Exec(ctx, `DELETE FROM wallet_ledger WHERE public_id=$1`, first.LedgerID); err != nil {
			t.Fatal(err)
		}
		response := managementRequest(t, router, http.MethodPost, path, token, map[string]any{"code": "HTTP-REPLAY"})
		if response.Code != http.StatusInternalServerError || !strings.Contains(response.Body.String(), "兑换结果暂未确认，请刷新后重试") || strings.Contains(response.Body.String(), "no rows") {
			t.Fatalf("missing receipt=%d %s", response.Code, response.Body)
		}
		var balance float64
		var count, uses, usedCount int
		if err := st.Pool.QueryRow(ctx, `SELECT w.balance::float8,
(SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1 AND type='redeem'),
(SELECT COUNT(*) FROM redeem_code_uses WHERE user_id=$1),
(SELECT used_count FROM redeem_codes WHERE code='HTTP-REPLAY') FROM wallets w WHERE w.user_id=$1`, user.ID).Scan(&balance, &count, &uses, &usedCount); err != nil || balance != 24 || count != 0 || uses != 1 || usedCount != 1 {
			t.Fatalf("missing receipt altered funds: balance=%v ledger=%d uses=%d usedCount=%d err=%v", balance, count, uses, usedCount, err)
		}
	})
}
