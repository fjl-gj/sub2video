package store

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrCustomerInput       = errors.New("客户资料无效")
	ErrCustomerProtected   = errors.New("不能冻结或降权当前管理员，也不能移除最后一位可用管理员")
	ErrCustomerEmailExists = errors.New("邮箱已被注册")
	ErrCustomerForbidden   = errors.New("仅可用管理员能够管理客户")
)

type AdminCustomerPatch struct {
	DisplayName *string `json:"displayName"`
	Status      *string `json:"status"`
	Role        *string `json:"role"`
}

func lockCustomerAdministrator(ctx context.Context, tx pgx.Tx, actorID int64) error {
	// Serialize membership changes so concurrent operators cannot both remove
	// the last administrator or use a role that changed during this operation.
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('sub2video:customer-administration'))`); err != nil {
		return err
	}
	var allowed bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id=$1 AND role='admin' AND status='active' AND deleted_at IS NULL)`, actorID).Scan(&allowed); err != nil {
		return err
	}
	if !allowed {
		return ErrCustomerForbidden
	}
	return nil
}

func appendCustomerAudit(ctx context.Context, tx pgx.Tx, actorID int64, action, target string, details map[string]any) error {
	raw, err := json.Marshal(details)
	if err != nil {
		return err
	}
	targetType := "customer"
	if action == "redeem_code.issue" {
		targetType = "redeem_code"
	}
	_, err = tx.Exec(ctx, `INSERT INTO admin_audit_logs(public_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,$4,$5,$6::jsonb)`, NewAuditID(), actorID, action, targetType, target, string(raw))
	return err
}

func adminCustomerByID(ctx context.Context, tx pgx.Tx, id string) (*AdminCustomer, error) {
	var item AdminCustomer
	err := tx.QueryRow(ctx, `SELECT u.public_id,u.email,u.display_name,u.role,u.status,COALESCE(w.balance,0)::float8,(SELECT COUNT(*) FROM generation_tasks t WHERE t.user_id=u.id),u.created_at FROM users u LEFT JOIN wallets w ON w.user_id=u.id WHERE u.public_id=$1 AND u.deleted_at IS NULL`, id).Scan(&item.ID, &item.Email, &item.DisplayName, &item.Role, &item.Status, &item.Balance, &item.TaskCount, &item.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	return &item, err
}

func (s *Store) CreateAdminCustomer(ctx context.Context, actorID int64, email, passwordHash, displayName string) (*AdminCustomer, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	displayName = strings.TrimSpace(displayName)
	if email == "" || len(email) > 255 || passwordHash == "" || utf8.RuneCountInString(displayName) < 1 || utf8.RuneCountInString(displayName) > 64 {
		return nil, ErrCustomerInput
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err := lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		return nil, err
	}
	user, err := createUserWithWalletTx(ctx, tx, email, passwordHash, displayName, displayName, 0)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			return nil, ErrCustomerEmailExists
		}
		return nil, err
	}
	if err := appendCustomerAudit(ctx, tx, actorID, "customer.create", user.PublicID, map[string]any{"email": email, "initialBalance": 0}); err != nil {
		return nil, err
	}
	item, err := adminCustomerByID(ctx, tx, user.PublicID)
	if err != nil {
		return nil, err
	}
	return item, tx.Commit(ctx)
}

func (s *Store) UpdateAdminCustomer(ctx context.Context, actorID int64, id string, in AdminCustomerPatch) (*AdminCustomer, error) {
	if in.DisplayName == nil && in.Status == nil && in.Role == nil {
		return nil, ErrCustomerInput
	}
	if in.DisplayName != nil {
		value := strings.TrimSpace(*in.DisplayName)
		if utf8.RuneCountInString(value) < 1 || utf8.RuneCountInString(value) > 64 {
			return nil, ErrCustomerInput
		}
		in.DisplayName = &value
	}
	if in.Status != nil && *in.Status != "active" && *in.Status != "frozen" {
		return nil, ErrCustomerInput
	}
	if in.Role != nil && *in.Role != "user" && *in.Role != "admin" {
		return nil, ErrCustomerInput
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err := lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		return nil, err
	}
	var userID int64
	var oldRole, oldStatus, name string
	err = tx.QueryRow(ctx, `SELECT id,role,status,display_name FROM users WHERE public_id=$1 AND deleted_at IS NULL FOR UPDATE`, id).Scan(&userID, &oldRole, &oldStatus, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	role, status := oldRole, oldStatus
	if in.Role != nil {
		role = *in.Role
	}
	if in.Status != nil {
		status = *in.Status
	}
	if in.DisplayName != nil {
		name = *in.DisplayName
	}
	if userID == actorID && (role != oldRole || status != oldStatus) {
		return nil, ErrCustomerProtected
	}
	if oldRole == "admin" && oldStatus == "active" && (role != "admin" || status != "active") {
		var admins int
		if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE role='admin' AND status='active' AND deleted_at IS NULL`).Scan(&admins); err != nil {
			return nil, err
		}
		if admins <= 1 {
			return nil, ErrCustomerProtected
		}
	}
	securityChange := role != oldRole || status != oldStatus
	if _, err := tx.Exec(ctx, `UPDATE users SET display_name=$1,role=$2,status=$3,token_version=token_version+CASE WHEN $4 THEN 1 ELSE 0 END,updated_at=NOW() WHERE id=$5`, name, role, status, securityChange, userID); err != nil {
		return nil, err
	}
	if securityChange {
		if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL`, userID); err != nil {
			return nil, err
		}
	}
	if err := appendCustomerAudit(ctx, tx, actorID, "customer.update", id, map[string]any{"displayName": name, "role": role, "status": status, "sessionsRevoked": securityChange}); err != nil {
		return nil, err
	}
	item, err := adminCustomerByID(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	s.InvalidateUserAuthCache(ctx, userID)
	return item, nil
}

func (s *Store) ResetAdminCustomerPassword(ctx context.Context, actorID int64, id, passwordHash string) error {
	if passwordHash == "" {
		return ErrCustomerInput
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		return err
	}
	var userID int64
	err = tx.QueryRow(ctx, `SELECT id FROM users WHERE public_id=$1 AND deleted_at IS NULL FOR UPDATE`, id).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE users SET password_hash=$1,token_version=token_version+1,updated_at=NOW() WHERE id=$2`, passwordHash, userID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL`, userID); err != nil {
		return err
	}
	if err := appendCustomerAudit(ctx, tx, actorID, "customer.reset_password", id, map[string]any{"sessionsRevoked": true}); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.InvalidateUserAuthCache(ctx, userID)
	return nil
}
