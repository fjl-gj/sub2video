package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"math"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
)

var ErrRedeemIssueInput = errors.New("请填写0.01–10000元、1–100次和未来90天内的到期时间")
var ErrRedeemIssueConflict = errors.New("发放状态已变化，请重新读取并核对本次发放")

type RedeemCodeIssue struct {
	RequestID        string    `json:"requestId"`
	ExpectedRevision string    `json:"expectedRevision"`
	Amount           float64   `json:"amount"`
	MaxUses          int       `json:"maxUses"`
	ExpiresAt        time.Time `json:"expiresAt"`
	Label            string    `json:"label"`
}

type IssuedRedeemCode struct {
	RedeemCodeIssue
	Code          string              `json:"code,omitempty"`
	RecordID      string              `json:"recordId"`
	MaskedCode    string              `json:"maskedCode"`
	CreatedAt     time.Time           `json:"createdAt"`
	AlreadyIssued bool                `json:"alreadyIssued"`
	Resolution    string              `json:"resolution"`
	State         RedeemIssuanceState `json:"state"`
}

type RedeemIssueReceipt struct {
	RequestID  string    `json:"requestId"`
	RecordID   string    `json:"recordId"`
	MaskedCode string    `json:"maskedCode"`
	Amount     float64   `json:"amount"`
	MaxUses    int       `json:"maxUses"`
	ExpiresAt  time.Time `json:"expiresAt"`
	Label      string    `json:"label"`
	CreatedAt  time.Time `json:"createdAt"`
}

type RedeemIssuanceState struct {
	Revision   string              `json:"revision"`
	Pending    *RedeemIssueReceipt `json:"pending"`
	Request    *RedeemIssueReceipt `json:"request"`
	Resolution *string             `json:"resolution"`
}

type RedeemIssueResolution struct {
	ExpectedRevision string `json:"expectedRevision"`
	Action           string `json:"action"`
}

type RedeemIssueResolutionResult struct {
	State           RedeemIssuanceState `json:"state"`
	AlreadyResolved bool                `json:"alreadyResolved"`
	Resolution      string              `json:"resolution"`
}

type redeemIssueFact struct {
	RequestID  string              `json:"requestId"`
	Resolution string              `json:"resolution"`
	Receipt    *RedeemIssueReceipt `json:"receipt,omitempty"`
}

type redeemIssueEvent struct {
	ID   int64
	Fact redeemIssueFact
}

const redeemIssueActionsSQL = `action IN ('redeem_code.issue','redeem_code.issue.resolve') AND details ? 'requestId'`

func validRedeemRequestID(value string) bool {
	if len(value) < 1 || len(value) > 128 {
		return false
	}
	for _, character := range value {
		if !(character >= 'a' && character <= 'z' || character >= 'A' && character <= 'Z' || character >= '0' && character <= '9' || character == '-' || character == '_') {
			return false
		}
	}
	return true
}

func validRedeemRevision(value string) bool {
	n, err := strconv.ParseInt(value, 10, 64)
	return err == nil && n >= 0 && strconv.FormatInt(n, 10) == value
}

func (in RedeemCodeIssue) validateFields() error {
	if !validRedeemRequestID(in.RequestID) || !validRedeemRevision(in.ExpectedRevision) || math.IsNaN(in.Amount) || math.IsInf(in.Amount, 0) || in.Amount < 0.01 || in.Amount > 10000 || math.Abs(in.Amount*100-math.Round(in.Amount*100)) > 0.000001 || in.MaxUses < 1 || in.MaxUses > 100 || in.ExpiresAt.IsZero() || utf8.RuneCountInString(in.Label) > 100 {
		return ErrRedeemIssueInput
	}
	return nil
}

func (in RedeemCodeIssue) Validate(now time.Time) error {
	if err := in.validateFields(); err != nil {
		return err
	}
	if !in.ExpiresAt.After(now) || in.ExpiresAt.After(now.Add(90*24*time.Hour)) {
		return ErrRedeemIssueInput
	}
	return nil
}

func (s *Store) IssueRedeemCode(ctx context.Context, actorID int64, in RedeemCodeIssue) (*IssuedRedeemCode, error) {
	in.Label = strings.TrimSpace(in.Label)
	in.ExpiresAt = in.ExpiresAt.UTC()
	if err := in.validateFields(); err != nil {
		return nil, err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err := lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		return nil, err
	}
	state, err := readRedeemIssuanceState(ctx, tx, actorID, in.RequestID)
	if err != nil {
		return nil, err
	}
	if state.Resolution != nil {
		if *state.Resolution == "cancelled" || state.Request == nil || !sameRedeemIssueTerms(in, state.Request) {
			return nil, ErrRedeemIssueConflict
		}
		out := issuedRedeemReceipt(in, state.Request, *state.Resolution, state)
		out.AlreadyIssued = true
		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
		return out, nil
	}
	if state.Pending != nil || state.Revision != in.ExpectedRevision {
		return nil, ErrRedeemIssueConflict
	}
	var now time.Time
	if err := tx.QueryRow(ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return nil, err
	}
	if err := in.Validate(now); err != nil {
		return nil, err
	}
	var random [16]byte
	if _, err := rand.Read(random[:]); err != nil {
		return nil, err
	}
	code := "S2V-" + strings.ToUpper(hex.EncodeToString(random[:]))
	var codeID int64
	var createdAt time.Time
	if err := tx.QueryRow(ctx, `INSERT INTO redeem_codes(code,amount,label,max_uses,expires_at) VALUES($1,$2,$3,$4,$5) RETURNING id,created_at`, code, in.Amount, in.Label, in.MaxUses, in.ExpiresAt).Scan(&codeID, &createdAt); err != nil {
		return nil, err
	}
	receipt := &RedeemIssueReceipt{RequestID: in.RequestID, RecordID: strconv.FormatInt(codeID, 10), MaskedCode: maskedRedeemCode(code), Amount: in.Amount, MaxUses: in.MaxUses, ExpiresAt: in.ExpiresAt, Label: in.Label, CreatedAt: createdAt}
	// These durable facts are also the issuance fence. Never persist the bearer
	// code in an audit event or return it from a replay/state query.
	if err := appendRedeemIssueFact(ctx, tx, actorID, "redeem_code.issue", redeemIssueFact{RequestID: in.RequestID, Resolution: "pending", Receipt: receipt}); err != nil {
		return nil, err
	}
	state, err = readRedeemIssuanceState(ctx, tx, actorID, in.RequestID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	out := issuedRedeemReceipt(in, receipt, "pending", state)
	out.Code = code
	return out, nil
}

func sameRedeemIssueTerms(in RedeemCodeIssue, receipt *RedeemIssueReceipt) bool {
	return in.Amount == receipt.Amount && in.MaxUses == receipt.MaxUses && in.ExpiresAt.Equal(receipt.ExpiresAt) && in.Label == receipt.Label
}

func issuedRedeemReceipt(in RedeemCodeIssue, receipt *RedeemIssueReceipt, resolution string, state RedeemIssuanceState) *IssuedRedeemCode {
	return &IssuedRedeemCode{RedeemCodeIssue: in, RecordID: receipt.RecordID, MaskedCode: receipt.MaskedCode, CreatedAt: receipt.CreatedAt, Resolution: resolution, State: state}
}

func latestRedeemIssueEvent(ctx context.Context, q routeQuerier, actorID int64, requestID string) (*redeemIssueEvent, error) {
	query := `SELECT id,details FROM admin_audit_logs WHERE actor_user_id=$1 AND ` + redeemIssueActionsSQL
	args := []any{actorID}
	if requestID != "" {
		query += ` AND details->>'requestId'=$2`
		args = append(args, requestID)
	}
	query += ` ORDER BY id DESC LIMIT 1`
	var event redeemIssueEvent
	var raw []byte
	if err := q.QueryRow(ctx, query, args...).Scan(&event.ID, &raw); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	if err := json.Unmarshal(raw, &event.Fact); err != nil {
		return nil, err
	}
	if !validRedeemRequestID(event.Fact.RequestID) || (event.Fact.Resolution != "pending" && event.Fact.Resolution != "confirmed" && event.Fact.Resolution != "cancelled") || (event.Fact.Resolution != "cancelled" && event.Fact.Receipt == nil) || (event.Fact.Receipt != nil && (event.Fact.Receipt.RequestID != event.Fact.RequestID || event.Fact.Receipt.RecordID == "")) {
		return nil, errors.New("invalid redemption issuance audit state")
	}
	return &event, nil
}

func readRedeemIssuanceState(ctx context.Context, q routeQuerier, actorID int64, requestID string) (RedeemIssuanceState, error) {
	state := RedeemIssuanceState{Revision: "0"}
	latest, err := latestRedeemIssueEvent(ctx, q, actorID, "")
	if err != nil {
		return state, err
	}
	if latest != nil {
		state.Revision = strconv.FormatInt(latest.ID, 10)
		if latest.Fact.Resolution == "pending" {
			state.Pending = latest.Fact.Receipt
		}
	}
	if requestID == "" {
		return state, nil
	}
	requested := latest
	if requested == nil || requested.Fact.RequestID != requestID {
		requested, err = latestRedeemIssueEvent(ctx, q, actorID, requestID)
		if err != nil {
			return state, err
		}
	}
	if requested != nil {
		state.Request = requested.Fact.Receipt
		resolution := requested.Fact.Resolution
		state.Resolution = &resolution
	}
	return state, nil
}

func appendRedeemIssueFact(ctx context.Context, tx pgx.Tx, actorID int64, action string, fact redeemIssueFact) error {
	raw, err := json.Marshal(fact)
	if err != nil {
		return err
	}
	target := fact.RequestID
	if fact.Receipt != nil {
		target = fact.Receipt.RecordID
	}
	_, err = tx.Exec(ctx, `INSERT INTO admin_audit_logs(public_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,'redeem_code',$4,$5::jsonb)`, NewAuditID(), actorID, action, target, string(raw))
	return err
}

func (s *Store) GetRedeemIssuanceState(ctx context.Context, actorID int64, requestID string) (*RedeemIssuanceState, error) {
	if requestID != "" && !validRedeemRequestID(requestID) {
		return nil, ErrRedeemIssueInput
	}
	tx, err := s.adminFinanceRead(ctx, actorID)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	state, err := readRedeemIssuanceState(ctx, tx, actorID, requestID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &state, nil
}

func (s *Store) ResolveRedeemCodeIssue(ctx context.Context, actorID int64, requestID string, in RedeemIssueResolution) (*RedeemIssueResolutionResult, error) {
	if !validRedeemRequestID(requestID) || !validRedeemRevision(in.ExpectedRevision) || (in.Action != "confirm" && in.Action != "cancel") {
		return nil, ErrRedeemIssueInput
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err := lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		return nil, err
	}
	state, err := readRedeemIssuanceState(ctx, tx, actorID, requestID)
	if err != nil {
		return nil, err
	}
	resolution := "confirmed"
	if in.Action == "cancel" {
		resolution = "cancelled"
	}
	if state.Resolution != nil && *state.Resolution != "pending" {
		if *state.Resolution != resolution {
			return nil, ErrRedeemIssueConflict
		}
		if err := tx.Commit(ctx); err != nil {
			return nil, err
		}
		return &RedeemIssueResolutionResult{State: state, AlreadyResolved: true, Resolution: resolution}, nil
	}
	if state.Revision != in.ExpectedRevision || (state.Pending != nil && state.Pending.RequestID != requestID) {
		return nil, ErrRedeemIssueConflict
	}
	if in.Action == "confirm" && state.Request == nil {
		return nil, ErrRedeemIssueConflict
	}
	if in.Action == "cancel" && state.Request != nil {
		var revokedAt *time.Time
		err := tx.QueryRow(ctx, `SELECT revoked_at FROM redeem_codes WHERE id=$1 FOR UPDATE`, state.Request.RecordID).Scan(&revokedAt)
		if err != nil {
			return nil, err
		}
		if revokedAt == nil {
			if _, err := tx.Exec(ctx, `UPDATE redeem_codes SET revoked_at=NOW() WHERE id=$1`, state.Request.RecordID); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO admin_audit_logs(public_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,'redeem_code.revoke','redeem_code',$3,jsonb_build_object('recordId',$4::bigint,'requestId',$5::text))`, NewAuditID(), actorID, state.Request.RecordID, state.Request.RecordID, requestID); err != nil {
				return nil, err
			}
		}
	}
	if err := appendRedeemIssueFact(ctx, tx, actorID, "redeem_code.issue.resolve", redeemIssueFact{RequestID: requestID, Resolution: resolution, Receipt: state.Request}); err != nil {
		return nil, err
	}
	state, err = readRedeemIssuanceState(ctx, tx, actorID, requestID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &RedeemIssueResolutionResult{State: state, Resolution: resolution}, nil
}
