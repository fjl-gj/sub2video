package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ErrNotFound = errors.New("not found")
var ErrAuthStateChanged = errors.New("authentication state changed")

type Store struct {
	Pool *pgxpool.Pool
	// AuthCache optionally caches non-secret user identity state for JWT
	// authentication lookups with short TTL and write-through invalidation.
	AuthCache UserAuthCache
	// A submission-scoped copy routes and validates materials/configuration
	// through its transaction. Never set this on the shared Store used by
	// handlers or workers; nested pool reads can exhaust the connection pool.
	routeTx      pgx.Tx
	videoPricing *videoPricingContext
}

type routeQuerier interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func (s *Store) routeDB() routeQuerier {
	if s.routeTx != nil {
		return s.routeTx
	}
	return s.Pool
}

func New(pool *pgxpool.Pool) *Store {
	return &Store{Pool: pool}
}

type User struct {
	ID              int64
	PublicID        string
	Email           string
	PasswordHash    string
	DisplayName     string
	Role            string
	Status          string
	TokenVersion    int
	EmailVerifiedAt *time.Time
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

func (u *User) IsActive() bool { return u.Status == "active" }

type Workspace struct {
	ID     int64
	UserID int64
	Name   string
}

func (s *Store) CreateUserWithWallet(ctx context.Context, email, passwordHash, displayName, workspaceName string, balance float64) (*User, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	user, err := createUserWithWalletTx(ctx, tx, email, passwordHash, displayName, workspaceName, balance)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return user, nil
}

func createUserWithWalletTx(ctx context.Context, tx pgx.Tx, email, passwordHash, displayName, workspaceName string, balance float64) (*User, error) {
	publicID := "u_" + shortID()
	var user User
	err := tx.QueryRow(ctx, `
INSERT INTO users (public_id, email, password_hash, display_name, role, status)
VALUES ($1, $2, $3, $4, 'user', 'active')
RETURNING id, public_id, email, password_hash, display_name, role, status, token_version, email_verified_at, created_at, updated_at
`, publicID, email, passwordHash, displayName).Scan(
		&user.ID, &user.PublicID, &user.Email, &user.PasswordHash, &user.DisplayName,
		&user.Role, &user.Status, &user.TokenVersion, &user.EmailVerifiedAt, &user.CreatedAt, &user.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}

	if _, err = tx.Exec(ctx, `INSERT INTO workspaces (user_id, name) VALUES ($1, $2)`, user.ID, workspaceName); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO wallets (user_id, balance) VALUES ($1, $2)`, user.ID, balance); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO user_drafts (user_id, draft_prompt) VALUES ($1, '')`, user.ID); err != nil {
		return nil, err
	}
	// seed default project
	foldersRaw, _ := marshalFolders(StandardFolders())
	prjID := NewProjectID()
	if _, err = tx.Exec(ctx, `
INSERT INTO projects (public_id, user_id, name, description, is_default, folders_json)
VALUES ($1,$2,'default作品','系统默认工程',TRUE,$3::jsonb)`, prjID, user.ID, string(foldersRaw)); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `UPDATE user_drafts SET current_project_public_id=$1 WHERE user_id=$2`, prjID, user.ID); err != nil {
		return nil, err
	}
	return &user, nil
}

func (s *Store) GetUserByEmail(ctx context.Context, email string) (*User, error) {
	row := s.Pool.QueryRow(ctx, `
SELECT id, public_id, email, password_hash, display_name, role, status, token_version, email_verified_at, created_at, updated_at
FROM users WHERE email = $1 AND deleted_at IS NULL`, email)
	return scanUser(row)
}

func (s *Store) GetUserByID(ctx context.Context, id int64) (*User, error) {
	row := s.Pool.QueryRow(ctx, `
SELECT id, public_id, email, password_hash, display_name, role, status, token_version, email_verified_at, created_at, updated_at
FROM users WHERE id = $1 AND deleted_at IS NULL`, id)
	return scanUser(row)
}

// GetUserForAuthByID resolves user identity for JWT middleware, using AuthCache
// when configured. Returned cached users intentionally omit PasswordHash.
func (s *Store) GetUserForAuthByID(ctx context.Context, id int64) (*User, error) {
	if s.AuthCache != nil {
		if cached, ok := s.AuthCache.Get(ctx, id); ok {
			return cached, nil
		}
	}
	user, err := s.GetUserByID(ctx, id)
	if err != nil {
		return nil, err
	}
	if s.AuthCache != nil {
		s.AuthCache.Set(ctx, user)
	}
	return user, nil
}

func (s *Store) InvalidateUserAuthCache(ctx context.Context, userID int64) {
	if s.AuthCache != nil && userID > 0 {
		s.AuthCache.Invalidate(ctx, userID)
	}
}

func scanUser(row pgx.Row) (*User, error) {
	var u User
	err := row.Scan(&u.ID, &u.PublicID, &u.Email, &u.PasswordHash, &u.DisplayName, &u.Role, &u.Status, &u.TokenVersion, &u.EmailVerifiedAt, &u.CreatedAt, &u.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	return &u, nil
}

func (s *Store) EmailExists(ctx context.Context, email string) (bool, error) {
	var n int
	err := s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE email = $1 AND deleted_at IS NULL`, email).Scan(&n)
	return n > 0, err
}

func (s *Store) GetWorkspaceName(ctx context.Context, userID int64) (string, error) {
	var name string
	err := s.Pool.QueryRow(ctx, `SELECT name FROM workspaces WHERE user_id = $1`, userID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	return name, err
}

func (s *Store) GetBalance(ctx context.Context, userID int64) (float64, error) {
	var bal float64
	err := s.Pool.QueryRow(ctx, `SELECT balance::float8 FROM wallets WHERE user_id = $1`, userID).Scan(&bal)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrNotFound
	}
	return bal, err
}

func (s *Store) SaveRefreshToken(ctx context.Context, userID int64, tokenHash string, expiresAt time.Time) error {
	_, err := s.Pool.Exec(ctx, `
INSERT INTO refresh_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`, userID, tokenHash, expiresAt)
	return err
}

// Token issuance is fenced by the identity version that was authenticated.
// A concurrent freeze, role change or password reset cannot issue a usable
// replacement refresh token after revoking the previous identity version.
func (s *Store) SaveRefreshTokenForVersion(ctx context.Context, userID int64, version int, tokenHash string, expiresAt time.Time) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	var current int
	var status string
	err = tx.QueryRow(ctx, `SELECT token_version,status FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, userID).Scan(&current, &status)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrAuthStateChanged
	}
	if err != nil {
		return err
	}
	if current != version || status != "active" {
		return ErrAuthStateChanged
	}
	if _, err := tx.Exec(ctx, `INSERT INTO refresh_tokens(user_id,token_hash,expires_at) VALUES($1,$2,$3)`, userID, tokenHash, expiresAt); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Consume a refresh token exactly once. Lock users before refresh rows, using
// the same order as account administration and password-reset transactions.
func (s *Store) ConsumeRefreshToken(ctx context.Context, tokenHash string) (*User, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	var userID int64
	err = tx.QueryRow(ctx, `SELECT user_id FROM refresh_tokens WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>NOW()`, tokenHash).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrAuthStateChanged
	}
	if err != nil {
		return nil, err
	}
	user, err := scanUser(tx.QueryRow(ctx, `SELECT id,public_id,email,password_hash,display_name,role,status,token_version,email_verified_at,created_at,updated_at FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE`, userID))
	if errors.Is(err, ErrNotFound) {
		return nil, ErrAuthStateChanged
	}
	if err != nil {
		return nil, err
	}
	if !user.IsActive() {
		return nil, ErrAuthStateChanged
	}
	tag, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at=NOW() WHERE token_hash=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>NOW()`, tokenHash, userID)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() != 1 {
		return nil, ErrAuthStateChanged
	}
	return user, tx.Commit(ctx)
}

func (s *Store) RevokeRefreshToken(ctx context.Context, tokenHash string) error {
	_, err := s.Pool.Exec(ctx, `
UPDATE refresh_tokens SET revoked_at = NOW() WHERE token_hash = $1 AND revoked_at IS NULL`, tokenHash)
	return err
}

func (s *Store) FindValidRefreshToken(ctx context.Context, tokenHash string) (userID int64, err error) {
	err = s.Pool.QueryRow(ctx, `
SELECT user_id FROM refresh_tokens
WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > NOW()`, tokenHash).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, ErrNotFound
	}
	return userID, err
}

func (s *Store) BumpTokenVersion(ctx context.Context, userID int64) error {
	_, err := s.Pool.Exec(ctx, `UPDATE users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`, userID)
	if err == nil {
		s.InvalidateUserAuthCache(ctx, userID)
	}
	return err
}

func (s *Store) MarkEmailVerified(ctx context.Context, userID int64) error {
	_, err := s.Pool.Exec(ctx, `UPDATE users SET email_verified_at = COALESCE(email_verified_at, NOW()), updated_at = NOW() WHERE id = $1`, userID)
	if err == nil {
		s.InvalidateUserAuthCache(ctx, userID)
	}
	return err
}

func (s *Store) UpdatePasswordHash(ctx context.Context, userID int64, passwordHash string) error {
	return s.updatePasswordHash(ctx, userID, passwordHash, nil)
}

func (s *Store) UpdatePasswordHashForVersion(ctx context.Context, userID int64, passwordHash string, tokenVersion int) error {
	return s.updatePasswordHash(ctx, userID, passwordHash, &tokenVersion)
}

func (s *Store) updatePasswordHash(ctx context.Context, userID int64, passwordHash string, tokenVersion *int) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `UPDATE users SET password_hash=$1,token_version=token_version+1,updated_at=NOW()
WHERE id=$2 AND deleted_at IS NULL AND ($3::integer IS NULL OR token_version=$3)`, passwordHash, userID, tokenVersion)
	if err != nil {
		return err
	}
	if tag.RowsAffected() != 1 {
		if tokenVersion != nil {
			return ErrAuthStateChanged
		}
		return ErrNotFound
	}
	if _, err := tx.Exec(ctx, `UPDATE refresh_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL`, userID); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return err
	}
	s.InvalidateUserAuthCache(ctx, userID)
	return nil
}

func (s *Store) CountUsers(ctx context.Context) (int, error) {
	var n int
	err := s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM users WHERE deleted_at IS NULL`).Scan(&n)
	return n, err
}

func (s *Store) SeedBasics(ctx context.Context) error {
	_, err := s.Pool.Exec(ctx, `
INSERT INTO recharge_products (public_id, amount, bonus, price, sort_order) VALUES
 ('p-1', 50, 0, 50, 1),
 ('p-2', 100, 5, 100, 2),
 ('p-3', 300, 24, 300, 3),
 ('p-4', 500, 50, 500, 4)
ON CONFLICT (public_id) DO NOTHING`)
	if err != nil {
		return err
	}
	_, err = s.Pool.Exec(ctx, `
INSERT INTO redeem_codes (code, amount, label) VALUES ('S2V-WELCOME-20', 20, '新用户体验金')
ON CONFLICT (code) DO NOTHING`)
	if err != nil {
		return err
	}
	_, err = s.Pool.Exec(ctx, `
INSERT INTO settings (key, value) VALUES
 ('initial_balance', '256'),
 ('storage_quota_gb', '5')
ON CONFLICT (key) DO NOTHING`)
	return err
}
