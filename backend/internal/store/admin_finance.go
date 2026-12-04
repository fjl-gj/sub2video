package store

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var ErrAdminFinanceInput = errors.New("账务查询参数无效")

type AdminLedgerEntry struct {
	ID           string    `json:"id"`
	Type         string    `json:"type"`
	TypeCode     string    `json:"typeCode"`
	Amount       float64   `json:"amount"`
	BalanceAfter float64   `json:"balanceAfter"`
	Description  string    `json:"description"`
	RefType      string    `json:"refType"`
	RefID        string    `json:"refId"`
	TaskID       string    `json:"taskId"`
	CreatedAt    time.Time `json:"createdAt"`
}

type AdminCustomerLedger struct {
	Items      []AdminLedgerEntry `json:"items"`
	Total      int                `json:"total"`
	Page       int                `json:"page"`
	PageSize   int                `json:"pageSize"`
	CustomerID string             `json:"customerId"`
	Balance    float64            `json:"balance"`
}

type AdminRedeemCode struct {
	ID         string     `json:"id"`
	MaskedCode string     `json:"maskedCode"`
	Label      string     `json:"label"`
	Amount     float64    `json:"amount"`
	MaxUses    *int       `json:"maxUses"`
	UsedCount  int        `json:"usedCount"`
	Status     string     `json:"status"`
	CreatedAt  time.Time  `json:"createdAt"`
	ExpiresAt  *time.Time `json:"expiresAt"`
	RevokedAt  *time.Time `json:"revokedAt"`
}

type AdminRedeemCodeList struct {
	Items    []AdminRedeemCode `json:"items"`
	Total    int               `json:"total"`
	Page     int               `json:"page"`
	PageSize int               `json:"pageSize"`
}

type AdminRedeemUse struct {
	ID          string    `json:"id"`
	UserID      string    `json:"userId"`
	Email       string    `json:"email"`
	DisplayName string    `json:"displayName"`
	Amount      float64   `json:"amount"`
	CreatedAt   time.Time `json:"createdAt"`
}

type AdminRedeemUseList struct {
	Items    []AdminRedeemUse `json:"items"`
	Total    int              `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"pageSize"`
}

type AdminRedeemRevocation struct {
	ID             string    `json:"id"`
	RevokedAt      time.Time `json:"revokedAt"`
	AlreadyRevoked bool      `json:"alreadyRevoked"`
}

// Reads share a snapshot so balances, ledger rows and pagination totals agree.
func (s *Store) adminFinanceRead(ctx context.Context, actorID int64) (pgx.Tx, error) {
	tx, err := s.Pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return nil, err
	}
	var allowed bool
	err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id=$1 AND role='admin' AND status='active' AND deleted_at IS NULL)`, actorID).Scan(&allowed)
	if err != nil || !allowed {
		_ = tx.Rollback(ctx)
		if err != nil {
			return nil, err
		}
		return nil, ErrCustomerForbidden
	}
	return tx, nil
}

func adminFinancePage(page, pageSize int) (int, int) {
	page, pageSize = normalizeAdminPagination(page, pageSize)
	return min(page, 100000), pageSize
}

func maskedRedeemCode(code string) string {
	characters := []rune(code)
	if len(characters) <= 4 {
		return "••••"
	}
	return "…" + string(characters[len(characters)-4:])
}

func (s *Store) ListAdminCustomerTransactions(ctx context.Context, actorID int64, customerID string, page, pageSize int) (*AdminCustomerLedger, error) {
	page, pageSize = adminFinancePage(page, pageSize)
	out := &AdminCustomerLedger{Items: []AdminLedgerEntry{}, CustomerID: customerID, Page: page, PageSize: pageSize}
	tx, err := s.adminFinanceRead(ctx, actorID)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var userID int64
	err = tx.QueryRow(ctx, `SELECT u.id,w.balance::float8 FROM users u JOIN wallets w ON w.user_id=u.id WHERE u.public_id=$1 AND u.deleted_at IS NULL`, customerID).Scan(&userID, &out.Balance)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if err = tx.QueryRow(ctx, `SELECT COUNT(*) FROM wallet_ledger WHERE user_id=$1`, userID).Scan(&out.Total); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT l.public_id,l.type,l.amount::float8,l.balance_after::float8,l.description,
 COALESCE(l.ref_type,''),COALESCE(l.ref_id,''),COALESCE(t.public_id,''),l.created_at
FROM wallet_ledger l
LEFT JOIN consumption_orders o ON l.ref_type='order' AND o.public_id=l.ref_id AND o.user_id=l.user_id
LEFT JOIN generation_tasks t ON t.user_id=l.user_id AND ((l.ref_type='task' AND t.public_id=l.ref_id) OR t.id=o.task_id)
WHERE l.user_id=$1 ORDER BY l.created_at DESC,l.id DESC LIMIT $2 OFFSET $3`, userID, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item AdminLedgerEntry
		if err = rows.Scan(&item.ID, &item.TypeCode, &item.Amount, &item.BalanceAfter, &item.Description, &item.RefType, &item.RefID, &item.TaskID, &item.CreatedAt); err != nil {
			return nil, err
		}
		item.Type = ledgerTypeCN(item.TypeCode)
		if item.RefType == "redeem_code" && item.RefID != "" {
			masked := maskedRedeemCode(item.RefID)
			item.Description = strings.ReplaceAll(item.Description, item.RefID, masked)
			item.RefID = masked
		}
		out.Items = append(out.Items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}

// Revoked takes precedence, then exhausted, then expired. Historical use counts
// remain visible when a code is stopped or expires.
const adminRedeemStatusSQL = `CASE WHEN revoked_at IS NOT NULL THEN 'revoked'
 WHEN max_uses IS NOT NULL AND used_count>=max_uses THEN 'exhausted'
 WHEN expires_at IS NOT NULL AND expires_at<=NOW() THEN 'expired' ELSE 'active' END`

func (s *Store) ListAdminRedeemCodes(ctx context.Context, actorID int64, page, pageSize int, status, keyword string) (*AdminRedeemCodeList, error) {
	status, keyword = strings.TrimSpace(status), strings.TrimSpace(keyword)
	if status != "" && status != "active" && status != "revoked" && status != "expired" && status != "exhausted" {
		return nil, ErrAdminFinanceInput
	}
	page, pageSize = adminFinancePage(page, pageSize)
	out := &AdminRedeemCodeList{Items: []AdminRedeemCode{}, Page: page, PageSize: pageSize}
	tx, err := s.adminFinanceRead(ctx, actorID)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	const source = `(SELECT id,label,amount,max_uses,used_count,created_at,expires_at,revoked_at,
 CASE WHEN length(code)>4 THEN '…'||RIGHT(code,4) ELSE '••••' END AS masked_code,` + adminRedeemStatusSQL + ` AS status FROM redeem_codes) c`
	const filter = ` WHERE ($1='' OR c.status=$1) AND ($2='' OR STRPOS(LOWER(c.label),LOWER($2))>0 OR STRPOS(LOWER(c.masked_code),LOWER($2))>0)`
	if err = tx.QueryRow(ctx, `SELECT COUNT(*) FROM `+source+filter, status, keyword).Scan(&out.Total); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT c.id::text,c.masked_code,c.label,c.amount::float8,c.max_uses,c.used_count,c.status,c.created_at,c.expires_at,c.revoked_at FROM `+source+filter+` ORDER BY c.created_at DESC,c.id DESC LIMIT $3 OFFSET $4`, status, keyword, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item AdminRedeemCode
		if err = rows.Scan(&item.ID, &item.MaskedCode, &item.Label, &item.Amount, &item.MaxUses, &item.UsedCount, &item.Status, &item.CreatedAt, &item.ExpiresAt, &item.RevokedAt); err != nil {
			return nil, err
		}
		out.Items = append(out.Items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}

func (s *Store) ListAdminRedeemUses(ctx context.Context, actorID int64, id string, page, pageSize int) (*AdminRedeemUseList, error) {
	codeID, err := strconv.ParseInt(id, 10, 64)
	if err != nil || codeID < 1 {
		return nil, ErrNotFound
	}
	page, pageSize = adminFinancePage(page, pageSize)
	out := &AdminRedeemUseList{Items: []AdminRedeemUse{}, Page: page, PageSize: pageSize}
	tx, err := s.adminFinanceRead(ctx, actorID)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var exists bool
	if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM redeem_codes WHERE id=$1)`, codeID).Scan(&exists); err != nil {
		return nil, err
	}
	if !exists {
		return nil, ErrNotFound
	}
	if err = tx.QueryRow(ctx, `SELECT COUNT(*) FROM redeem_code_uses WHERE code_id=$1`, codeID).Scan(&out.Total); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, `SELECT r.id::text,u.public_id,u.email,u.display_name,c.amount::float8,r.created_at
FROM redeem_code_uses r JOIN users u ON u.id=r.user_id JOIN redeem_codes c ON c.id=r.code_id
WHERE r.code_id=$1 ORDER BY r.created_at DESC,r.id DESC LIMIT $2 OFFSET $3`, codeID, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item AdminRedeemUse
		if err = rows.Scan(&item.ID, &item.UserID, &item.Email, &item.DisplayName, &item.Amount, &item.CreatedAt); err != nil {
			return nil, err
		}
		out.Items = append(out.Items, item)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}

func (s *Store) RevokeAdminRedeemCode(ctx context.Context, actorID int64, id string) (*AdminRedeemRevocation, error) {
	codeID, err := strconv.ParseInt(id, 10, 64)
	if err != nil || codeID < 1 {
		return nil, ErrNotFound
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err = lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		return nil, err
	}
	var revokedAt *time.Time
	err = tx.QueryRow(ctx, `SELECT revoked_at FROM redeem_codes WHERE id=$1 FOR UPDATE`, codeID).Scan(&revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	out := &AdminRedeemRevocation{ID: strconv.FormatInt(codeID, 10), AlreadyRevoked: revokedAt != nil}
	if revokedAt != nil {
		out.RevokedAt = *revokedAt
		return out, tx.Commit(ctx)
	}
	if err = tx.QueryRow(ctx, `UPDATE redeem_codes SET revoked_at=NOW() WHERE id=$1 RETURNING revoked_at`, codeID).Scan(&out.RevokedAt); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO admin_audit_logs(public_id,actor_user_id,action,target_type,target_id,details)
VALUES($1,$2,'redeem_code.revoke','redeem_code',$3,jsonb_build_object('recordId',$4::bigint))`, NewAuditID(), actorID, out.ID, codeID); err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}
