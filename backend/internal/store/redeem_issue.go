package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

var ErrRedeemIssueInput = errors.New("请填写0.01–10000元、1–100次和未来90天内的到期时间")

type RedeemCodeIssue struct {
	Amount    float64   `json:"amount"`
	MaxUses   int       `json:"maxUses"`
	ExpiresAt time.Time `json:"expiresAt"`
	Label     string    `json:"label"`
}

type IssuedRedeemCode struct {
	RedeemCodeIssue
	Code string `json:"code"`
}

func (in RedeemCodeIssue) Validate(now time.Time) error {
	if math.IsNaN(in.Amount) || math.IsInf(in.Amount, 0) || in.Amount < 0.01 || in.Amount > 10000 || math.Abs(in.Amount*100-math.Round(in.Amount*100)) > 0.000001 || in.MaxUses < 1 || in.MaxUses > 100 || !in.ExpiresAt.After(now) || in.ExpiresAt.After(now.Add(90*24*time.Hour)) || utf8.RuneCountInString(in.Label) > 100 {
		return ErrRedeemIssueInput
	}
	return nil
}

func (s *Store) IssueRedeemCode(ctx context.Context, actorID int64, in RedeemCodeIssue) (*IssuedRedeemCode, error) {
	in.Label = strings.TrimSpace(in.Label)
	if err := in.Validate(time.Now()); err != nil {
		return nil, err
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return nil, err
	}
	code := "S2V-" + strings.ToUpper(hex.EncodeToString(random[:]))
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err := lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		return nil, err
	}
	var codeID int64
	if err := tx.QueryRow(ctx, `INSERT INTO redeem_codes(code,amount,label,max_uses,expires_at) VALUES($1,$2,$3,$4,$5) RETURNING id`, code, in.Amount, in.Label, in.MaxUses, in.ExpiresAt).Scan(&codeID); err != nil {
		return nil, err
	}
	// Audit the internal record and terms, never the bearer redemption code.
	if err := appendCustomerAudit(ctx, tx, actorID, "redeem_code.issue", strconv.FormatInt(codeID, 10), map[string]any{"recordId": codeID, "amount": in.Amount, "maxUses": in.MaxUses, "expiresAt": in.ExpiresAt, "label": in.Label}); err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &IssuedRedeemCode{RedeemCodeIssue: in, Code: code}, nil
}
