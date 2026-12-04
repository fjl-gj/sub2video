package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/mail"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

var (
	ErrInviteInput              = errors.New("邀请码资料无效，请检查邮箱、次数、额度和到期时间")
	ErrInviteForbidden          = errors.New("没有管理此邀请的权限")
	ErrInviteInvalid            = errors.New("邀请码无效、已到期、已停用或不适用于此邮箱")
	ErrInviteRequired           = errors.New("当前仅接受邀请注册，请填写邀请码")
	ErrInviteLimit              = errors.New("邀请名额已用完，请等待未使用的邀请码到期或联系管理员")
	ErrInviteDisabled           = errors.New("邀请好友暂未开放")
	ErrInviteRegistrationClosed = errors.New("暂停注册")
	ErrInviteEmailExists        = errors.New("邮箱已被注册")
)

type InvitationPolicy struct {
	Required           bool    `json:"required"`
	UserInvitesEnabled bool    `json:"userInvitesEnabled"`
	UserInviteLimit    int     `json:"userInviteLimit"`
	UserInviteCredit   float64 `json:"userInviteCredit"`
	UserInviteDays     int     `json:"userInviteDays"`
}

func (p InvitationPolicy) Validate() error {
	if p.UserInviteLimit < 0 || p.UserInviteLimit > 100 || !validInviteCredit(p.UserInviteCredit) || p.UserInviteDays < 1 || p.UserInviteDays > 90 {
		return ErrInviteInput
	}
	return nil
}

type InvitationIssue struct {
	Label     string    `json:"label"`
	Email     string    `json:"email"`
	MaxUses   int       `json:"maxUses"`
	Credit    float64   `json:"credit"`
	ExpiresAt time.Time `json:"expiresAt"`
}

type Invitation struct {
	ID              string     `json:"id"`
	MaskedCode      string     `json:"maskedCode"`
	Label           string     `json:"label"`
	BoundEmail      string     `json:"boundEmail,omitempty"`
	MaxUses         int        `json:"maxUses"`
	UsedCount       int        `json:"usedCount"`
	Credit          float64    `json:"credit"`
	IssuedCredit    float64    `json:"issuedCredit"`
	EffectiveCredit float64    `json:"effectiveCredit"`
	ExpiresAt       time.Time  `json:"expiresAt"`
	RevokedAt       *time.Time `json:"revokedAt,omitempty"`
	Source          string     `json:"source"`
	CreatedAt       time.Time  `json:"createdAt"`
	OwnerID         string     `json:"ownerId"`
	OwnerName       string     `json:"ownerName"`
	Status          string     `json:"status"`
}
type IssuedInvitation struct {
	Invitation Invitation `json:"invitation"`
	Code       string     `json:"code"`
}
type InvitationQuota struct {
	Limit            int `json:"limit"`
	Used             int `json:"used"`
	Reserved         int `json:"reserved"`
	AvailableToIssue int `json:"availableToIssue"`
}
type InvitationList struct {
	Items    []Invitation     `json:"items"`
	Total    int              `json:"total"`
	Page     int              `json:"page"`
	PageSize int              `json:"pageSize"`
	Policy   InvitationPolicy `json:"policy"`
	Quota    *InvitationQuota `json:"quota,omitempty"`
}
type InvitationUse struct {
	UserID      string    `json:"userId"`
	DisplayName string    `json:"displayName"`
	Email       string    `json:"email,omitempty"`
	MaskedEmail string    `json:"maskedEmail"`
	Credit      float64   `json:"credit"`
	CreatedAt   time.Time `json:"createdAt"`
}
type InvitationUseList struct {
	Items    []InvitationUse `json:"items"`
	Total    int             `json:"total"`
	Page     int             `json:"page"`
	PageSize int             `json:"pageSize"`
}

type inviteSettings struct {
	policy              InvitationPolicy
	registrationEnabled bool
	initialBalance      string
}

var inviteSettingKeys = []string{"registration_enabled", "initial_balance", "invite_required", "user_invites_enabled", "user_invite_limit", "user_invite_credit", "user_invite_days"}

func validInviteCredit(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0) && value >= 0 && value <= 10000 && math.Abs(value*100-math.Round(value*100)) < 0.000001
}
func normalizeInviteEmail(value string) (string, error) {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		return "", nil
	}
	parsed, err := mail.ParseAddress(value)
	if err != nil || parsed.Address != value || len(value) > 255 || !strings.Contains(value, "@") {
		return "", ErrInviteInput
	}
	return value, nil
}
func inviteHash(code string) (string, bool) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if !strings.HasPrefix(code, "S2I-") || len(code) != 36 {
		return "", false
	}
	if _, err := hex.DecodeString(code[4:]); err != nil {
		return "", false
	}
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:]), true
}

func readInviteSettings(ctx context.Context, q routeQuerier) (inviteSettings, error) {
	value := inviteSettings{registrationEnabled: true, policy: InvitationPolicy{UserInviteLimit: 3, UserInviteDays: 7}}
	rows, err := q.Query(ctx, `SELECT key,value FROM settings WHERE key=ANY($1)`, inviteSettingKeys)
	if err != nil {
		return value, err
	}
	defer rows.Close()
	values := map[string]string{}
	for rows.Next() {
		var key, text string
		if err := rows.Scan(&key, &text); err != nil {
			return value, err
		}
		values[key] = strings.TrimSpace(text)
	}
	if err := rows.Err(); err != nil {
		return value, err
	}
	boolean := func(key string, fallback bool) (bool, error) {
		text, ok := values[key]
		if !ok || text == "" {
			return fallback, nil
		}
		switch text {
		case "true", "1":
			return true, nil
		case "false", "0":
			return false, nil
		}
		return false, fmt.Errorf("invalid invitation setting %s", key)
	}
	if value.registrationEnabled, err = boolean("registration_enabled", true); err != nil {
		return value, err
	}
	if value.policy.Required, err = boolean("invite_required", false); err != nil {
		return value, err
	}
	if value.policy.UserInvitesEnabled, err = boolean("user_invites_enabled", false); err != nil {
		return value, err
	}
	if text := values["user_invite_limit"]; text != "" {
		value.policy.UserInviteLimit, err = strconv.Atoi(text)
		if err != nil {
			return value, fmt.Errorf("invalid invitation limit: %w", err)
		}
	}
	if text := values["user_invite_credit"]; text != "" {
		value.policy.UserInviteCredit, err = strconv.ParseFloat(text, 64)
		if err != nil {
			return value, fmt.Errorf("invalid invitation credit: %w", err)
		}
	}
	if text := values["user_invite_days"]; text != "" {
		value.policy.UserInviteDays, err = strconv.Atoi(text)
		if err != nil {
			return value, fmt.Errorf("invalid invitation days: %w", err)
		}
	}
	if err := value.policy.Validate(); err != nil {
		return value, fmt.Errorf("invalid stored invitation policy")
	}
	value.initialBalance = values["initial_balance"]
	return value, nil
}
func (s *Store) GetInvitationPolicy(ctx context.Context) (InvitationPolicy, error) {
	settings, err := readInviteSettings(ctx, s.routeDB())
	return settings.policy, err
}
func (s *Store) SaveInvitationPolicy(ctx context.Context, actorID int64, policy InvitationPolicy) error {
	if err := policy.Validate(); err != nil {
		return err
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err = lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		if errors.Is(err, ErrCustomerForbidden) {
			return ErrInviteForbidden
		}
		return err
	}
	values := map[string]string{"invite_required": strconv.FormatBool(policy.Required), "user_invites_enabled": strconv.FormatBool(policy.UserInvitesEnabled), "user_invite_limit": strconv.Itoa(policy.UserInviteLimit), "user_invite_credit": strconv.FormatFloat(policy.UserInviteCredit, 'f', 2, 64), "user_invite_days": strconv.Itoa(policy.UserInviteDays)}
	for key, value := range values {
		if _, err = tx.Exec(ctx, `INSERT INTO settings(key,value,updated_at) VALUES($1,$2,NOW()) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_at=NOW()`, key, value); err != nil {
			return err
		}
	}
	if err = invitationAudit(ctx, tx, actorID, "invitation.policy", "platform", policy); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

type invitationOwner struct {
	id                           int64
	publicID, name, role, status string
	deleted                      bool
}

func invitationOwnerRow(ctx context.Context, q routeQuerier, id int64, lock bool) (invitationOwner, error) {
	var owner invitationOwner
	sql := `SELECT id,public_id,display_name,role,status,deleted_at IS NOT NULL FROM users WHERE id=$1`
	if lock {
		sql += ` FOR UPDATE`
	}
	err := q.QueryRow(ctx, sql, id).Scan(&owner.id, &owner.publicID, &owner.name, &owner.role, &owner.status, &owner.deleted)
	if errors.Is(err, pgx.ErrNoRows) {
		return owner, ErrInviteForbidden
	}
	return owner, err
}
func activeInvitationOwner(owner invitationOwner) bool {
	return !owner.deleted && owner.status == "active"
}
func invitationAudit(ctx context.Context, tx pgx.Tx, actorID int64, action, target string, details any) error {
	raw, err := json.Marshal(details)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `INSERT INTO admin_audit_logs(public_id,actor_user_id,action,target_type,target_id,details) VALUES($1,$2,$3,'invitation',$4,$5::jsonb)`, NewAuditID(), actorID, action, target, string(raw))
	return err
}
func invitationUsage(ctx context.Context, q routeQuerier, ownerID int64, policy InvitationPolicy) (InvitationQuota, error) {
	quota := InvitationQuota{Limit: policy.UserInviteLimit}
	err := q.QueryRow(ctx, `SELECT COALESCE(SUM(used_count),0),COALESCE(SUM(CASE WHEN revoked_at IS NULL AND expires_at>NOW() THEN max_uses-used_count ELSE 0 END),0) FROM invite_codes WHERE owner_user_id=$1 AND source='user'`, ownerID).Scan(&quota.Used, &quota.Reserved)
	quota.AvailableToIssue = max(0, quota.Limit-quota.Used-quota.Reserved)
	if !policy.UserInvitesEnabled {
		quota.AvailableToIssue = 0
	}
	return quota, err
}
func (s *Store) IssueInvitation(ctx context.Context, actorID int64, in InvitationIssue) (*IssuedInvitation, error) {
	return s.issueInvitation(ctx, actorID, in, false)
}
func (s *Store) IssuePersonalInvitation(ctx context.Context, actorID int64, in InvitationIssue) (*IssuedInvitation, error) {
	return s.issueInvitation(ctx, actorID, in, true)
}
func (s *Store) issueInvitation(ctx context.Context, actorID int64, in InvitationIssue, personalOnly bool) (*IssuedInvitation, error) {
	in.Label = strings.TrimSpace(in.Label)
	email, err := normalizeInviteEmail(in.Email)
	if err != nil || utf8.RuneCountInString(in.Label) > 100 {
		return nil, ErrInviteInput
	}
	in.Email = email
	actor, err := invitationOwnerRow(ctx, s.Pool, actorID, false)
	if err != nil {
		return nil, err
	}
	if !activeInvitationOwner(actor) {
		return nil, ErrInviteForbidden
	}
	admin := actor.role == "admin" && !personalOnly
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if admin {
		if err = lockCustomerAdministrator(ctx, tx, actorID); err != nil {
			if errors.Is(err, ErrCustomerForbidden) {
				return nil, ErrInviteForbidden
			}
			return nil, err
		}
	}
	owner, err := invitationOwnerRow(ctx, tx, actorID, true)
	if err != nil {
		return nil, err
	}
	if !activeInvitationOwner(owner) || (admin && owner.role != "admin") {
		return nil, ErrInviteForbidden
	}
	settings, err := readInviteSettings(ctx, tx)
	if err != nil {
		return nil, err
	}
	var now time.Time
	if err = tx.QueryRow(ctx, `SELECT NOW()`).Scan(&now); err != nil {
		return nil, err
	}
	source := "admin"
	if !admin {
		source = "user"
		if !settings.policy.UserInvitesEnabled {
			return nil, ErrInviteDisabled
		}
		quota, err := invitationUsage(ctx, tx, actorID, settings.policy)
		if err != nil {
			return nil, err
		}
		if quota.AvailableToIssue < 1 {
			return nil, ErrInviteLimit
		}
		in.MaxUses = 1
		in.Credit = settings.policy.UserInviteCredit
		in.ExpiresAt = now.Add(time.Duration(settings.policy.UserInviteDays) * 24 * time.Hour)
	}
	if in.MaxUses < 1 || in.MaxUses > 100 || !validInviteCredit(in.Credit) || !in.ExpiresAt.After(now) || in.ExpiresAt.After(now.Add(90*24*time.Hour)) {
		return nil, ErrInviteInput
	}
	var bytes [16]byte
	if _, err = rand.Read(bytes[:]); err != nil {
		return nil, err
	}
	code := "S2I-" + strings.ToUpper(hex.EncodeToString(bytes[:]))
	hash, _ := inviteHash(code)
	item := Invitation{ID: "inv_" + shortID(), MaskedCode: "S2I-…" + code[len(code)-4:], Label: in.Label, BoundEmail: in.Email, MaxUses: in.MaxUses, Credit: in.Credit, IssuedCredit: in.Credit, EffectiveCredit: in.Credit, ExpiresAt: in.ExpiresAt, Source: source, OwnerID: owner.publicID, OwnerName: owner.name, Status: "active"}
	if err = tx.QueryRow(ctx, `INSERT INTO invite_codes(public_id,code_hash,masked_code,owner_user_id,source,label,bound_email,max_uses,credit,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING created_at`, item.ID, hash, item.MaskedCode, actorID, source, in.Label, in.Email, in.MaxUses, in.Credit, in.ExpiresAt).Scan(&item.CreatedAt); err != nil {
		return nil, err
	}
	if admin {
		if err = invitationAudit(ctx, tx, actorID, "invitation.issue", item.ID, map[string]any{"label": in.Label, "boundEmail": in.Email, "maxUses": in.MaxUses, "credit": in.Credit, "expiresAt": in.ExpiresAt, "source": source}); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &IssuedInvitation{Invitation: item, Code: code}, nil
}

type lockedInvitation struct {
	id, ownerID                  int64
	publicID, source, boundEmail string
	maxUses, usedCount           int
	credit                       float64
	expiresAt                    time.Time
	revokedAt                    *time.Time
}

func lockInvitationByHash(ctx context.Context, tx pgx.Tx, hash string) (lockedInvitation, invitationOwner, error) {
	var item lockedInvitation
	var empty invitationOwner
	err := tx.QueryRow(ctx, `SELECT owner_user_id FROM invite_codes WHERE code_hash=$1`, hash).Scan(&item.ownerID)
	if errors.Is(err, pgx.ErrNoRows) {
		return item, empty, ErrInviteInvalid
	}
	if err != nil {
		return item, empty, err
	}
	owner, err := invitationOwnerRow(ctx, tx, item.ownerID, true)
	if err != nil {
		if errors.Is(err, ErrInviteForbidden) {
			return item, owner, ErrInviteInvalid
		}
		return item, owner, err
	}
	err = tx.QueryRow(ctx, `SELECT id,public_id,owner_user_id,source,bound_email,max_uses,used_count,credit::float8,expires_at,revoked_at FROM invite_codes WHERE code_hash=$1 FOR UPDATE`, hash).Scan(&item.id, &item.publicID, &item.ownerID, &item.source, &item.boundEmail, &item.maxUses, &item.usedCount, &item.credit, &item.expiresAt, &item.revokedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return item, owner, ErrInviteInvalid
	}
	return item, owner, err
}
func validateLockedInvitation(ctx context.Context, tx pgx.Tx, item lockedInvitation, owner invitationOwner, settings inviteSettings, email string) (float64, error) {
	var now time.Time
	if err := tx.QueryRow(ctx, `SELECT clock_timestamp()`).Scan(&now); err != nil {
		return 0, err
	}
	if !activeInvitationOwner(owner) || item.revokedAt != nil || !item.expiresAt.After(now) || item.usedCount >= item.maxUses || item.boundEmail != "" && item.boundEmail != email {
		return 0, ErrInviteInvalid
	}
	if item.source == "admin" {
		if owner.role != "admin" {
			return 0, ErrInviteInvalid
		}
		return item.credit, nil
	}
	if !settings.policy.UserInvitesEnabled {
		return 0, ErrInviteDisabled
	}
	quota, err := invitationUsage(ctx, tx, owner.id, settings.policy)
	if err != nil {
		return 0, err
	}
	if quota.Used >= settings.policy.UserInviteLimit {
		return 0, ErrInviteLimit
	}
	return math.Min(item.credit, settings.policy.UserInviteCredit), nil
}
func (s *Store) ValidateRegistrationInvitation(ctx context.Context, email, code string) error {
	email, err := normalizeInviteEmail(email)
	if err != nil || email == "" {
		return ErrInviteInput
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	settings, err := readInviteSettings(ctx, tx)
	if err != nil {
		return err
	}
	if !settings.registrationEnabled {
		return ErrInviteRegistrationClosed
	}
	if strings.TrimSpace(code) == "" {
		if settings.policy.Required {
			return ErrInviteRequired
		}
		return nil
	}
	hash, ok := inviteHash(code)
	if !ok {
		return ErrInviteInvalid
	}
	item, owner, err := lockInvitationByHash(ctx, tx, hash)
	if err != nil {
		return err
	}
	settings, err = readInviteSettings(ctx, tx)
	if err != nil {
		return err
	}
	if !settings.registrationEnabled {
		return ErrInviteRegistrationClosed
	}
	_, err = validateLockedInvitation(ctx, tx, item, owner, settings, email)
	return err
}
func (s *Store) RegisterWithInvitation(ctx context.Context, email, passwordHash, displayName, workspaceName, code string, emailVerified bool) (*User, error) {
	email, err := normalizeInviteEmail(email)
	displayName = strings.TrimSpace(displayName)
	workspaceName = strings.TrimSpace(workspaceName)
	if err != nil || email == "" || passwordHash == "" || utf8.RuneCountInString(displayName) < 1 || utf8.RuneCountInString(displayName) > 64 || workspaceName == "" || utf8.RuneCountInString(workspaceName) > 128 {
		return nil, ErrInviteInput
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	settings, err := readInviteSettings(ctx, tx)
	if err != nil {
		return nil, err
	}
	if !settings.registrationEnabled {
		return nil, ErrInviteRegistrationClosed
	}
	var item lockedInvitation
	var credit float64
	hasCode := strings.TrimSpace(code) != ""
	if hasCode {
		hash, ok := inviteHash(code)
		if !ok {
			return nil, ErrInviteInvalid
		}
		var owner invitationOwner
		item, owner, err = lockInvitationByHash(ctx, tx, hash)
		if err != nil {
			return nil, err
		}
		settings, err = readInviteSettings(ctx, tx)
		if err != nil {
			return nil, err
		}
		if !settings.registrationEnabled {
			return nil, ErrInviteRegistrationClosed
		}
		credit, err = validateLockedInvitation(ctx, tx, item, owner, settings, email)
		if err != nil {
			return nil, err
		}
	} else {
		if settings.policy.Required {
			return nil, ErrInviteRequired
		}
		if settings.initialBalance != "" {
			credit, err = strconv.ParseFloat(settings.initialBalance, 64)
			if err != nil || math.IsNaN(credit) || math.IsInf(credit, 0) || credit < 0 || credit >= 1e10 {
				return nil, fmt.Errorf("invalid registration initial balance")
			}
		}
	}
	user, err := createUserWithWalletTx(ctx, tx, email, passwordHash, displayName, workspaceName, credit)
	if err != nil {
		var duplicate *pgconn.PgError
		if errors.As(err, &duplicate) && duplicate.Code == "23505" && duplicate.ConstraintName == "uk_users_email_active" {
			return nil, ErrInviteEmailExists
		}
		return nil, err
	}
	if emailVerified {
		var at time.Time
		if err = tx.QueryRow(ctx, `UPDATE users SET email_verified_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING email_verified_at`, user.ID).Scan(&at); err != nil {
			return nil, err
		}
		user.EmailVerifiedAt = &at
	}
	if hasCode {
		if _, err = tx.Exec(ctx, `INSERT INTO invite_code_uses(invite_id,user_id,credit) VALUES($1,$2,$3)`, item.id, user.ID, credit); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(ctx, `UPDATE invite_codes SET used_count=used_count+1 WHERE id=$1`, item.id); err != nil {
			return nil, err
		}
		if credit > 0 {
			if _, err = tx.Exec(ctx, `INSERT INTO wallet_ledger(public_id,user_id,type,amount,balance_after,ref_type,ref_id,description) VALUES($1,$2,'invite_credit',$3,$3,'invitation',$4,'邀请体验额度')`, NewLedgerID(), user.ID, credit, item.publicID); err != nil {
				return nil, err
			}
		}
	} else if credit > 0 {
		if _, err = tx.Exec(ctx, `INSERT INTO wallet_ledger(public_id,user_id,type,amount,balance_after,ref_type,ref_id,description) VALUES($1,$2,'registration_credit',$3,$3,'registration',$4,'注册初始额度')`, NewLedgerID(), user.ID, credit, user.PublicID); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return user, nil
}

func invitationPage(page, pageSize int) (int, int) {
	if page < 1 {
		page = 1
	}
	if pageSize < 1 {
		pageSize = 20
	}
	if pageSize > 100 {
		pageSize = 100
	}
	if page > 100000 {
		page = 100000
	}
	return page, pageSize
}
func (s *Store) ListInvitations(ctx context.Context, actorID int64, admin bool, page, pageSize int) (*InvitationList, error) {
	page, pageSize = invitationPage(page, pageSize)
	result := &InvitationList{Items: []Invitation{}, Page: page, PageSize: pageSize}
	actor, err := invitationOwnerRow(ctx, s.Pool, actorID, false)
	if err != nil {
		return nil, err
	}
	if !activeInvitationOwner(actor) || (admin && actor.role != "admin") {
		return nil, ErrInviteForbidden
	}
	result.Policy, err = s.GetInvitationPolicy(ctx)
	if err != nil {
		return nil, err
	}
	if !admin {
		quota, err := invitationUsage(ctx, s.Pool, actorID, result.Policy)
		if err != nil {
			return nil, err
		}
		result.Quota = &quota
	}
	if err = s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM invite_codes WHERE $1 OR owner_user_id=$2`, admin, actorID).Scan(&result.Total); err != nil {
		return nil, err
	}
	rows, err := s.Pool.Query(ctx, `SELECT i.public_id,i.masked_code,i.label,i.bound_email,i.max_uses,i.used_count,i.credit::float8,i.expires_at,i.revoked_at,i.source,i.created_at,u.public_id,u.display_name FROM invite_codes i JOIN users u ON u.id=i.owner_user_id WHERE $1 OR i.owner_user_id=$2 ORDER BY i.created_at DESC,i.id DESC LIMIT $3 OFFSET $4`, admin, actorID, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item Invitation
		if err = rows.Scan(&item.ID, &item.MaskedCode, &item.Label, &item.BoundEmail, &item.MaxUses, &item.UsedCount, &item.IssuedCredit, &item.ExpiresAt, &item.RevokedAt, &item.Source, &item.CreatedAt, &item.OwnerID, &item.OwnerName); err != nil {
			return nil, err
		}
		item.Credit = item.IssuedCredit
		if item.Source == "user" {
			item.Credit = math.Min(item.Credit, result.Policy.UserInviteCredit)
		}
		item.EffectiveCredit = item.Credit
		item.Status = "active"
		switch {
		case item.RevokedAt != nil:
			item.Status = "revoked"
		case !item.ExpiresAt.After(time.Now()):
			item.Status = "expired"
		case item.UsedCount >= item.MaxUses:
			item.Status = "exhausted"
		}
		result.Items = append(result.Items, item)
	}
	return result, rows.Err()
}
func (s *Store) ListInvitationUses(ctx context.Context, actorID int64, invitationID string, admin bool, page, pageSize int) (*InvitationUseList, error) {
	page, pageSize = invitationPage(page, pageSize)
	result := &InvitationUseList{Items: []InvitationUse{}, Page: page, PageSize: pageSize}
	actor, err := invitationOwnerRow(ctx, s.Pool, actorID, false)
	if err != nil {
		return nil, err
	}
	if !activeInvitationOwner(actor) || (admin && actor.role != "admin") {
		return nil, ErrInviteForbidden
	}
	var codeID int64
	if err = s.Pool.QueryRow(ctx, `SELECT id FROM invite_codes WHERE public_id=$1 AND ($2 OR owner_user_id=$3)`, invitationID, admin, actorID).Scan(&codeID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if err = s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM invite_code_uses WHERE invite_id=$1`, codeID).Scan(&result.Total); err != nil {
		return nil, err
	}
	rows, err := s.Pool.Query(ctx, `SELECT u.public_id,u.display_name,u.email,c.credit::float8,c.created_at FROM invite_code_uses c JOIN users u ON u.id=c.user_id WHERE c.invite_id=$1 ORDER BY c.created_at DESC,c.id DESC LIMIT $2 OFFSET $3`, codeID, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item InvitationUse
		var email string
		if err = rows.Scan(&item.UserID, &item.DisplayName, &email, &item.Credit, &item.CreatedAt); err != nil {
			return nil, err
		}
		item.MaskedEmail = maskInvitationEmail(email)
		if admin {
			item.Email = email
		} else if strings.Contains(strings.ToLower(item.DisplayName), strings.ToLower(email)) {
			item.DisplayName = strings.ReplaceAll(item.DisplayName, email, item.MaskedEmail)
			if strings.Contains(strings.ToLower(item.DisplayName), strings.ToLower(email)) {
				item.DisplayName = item.MaskedEmail
			}
		}
		result.Items = append(result.Items, item)
	}
	return result, rows.Err()
}
func maskInvitationEmail(email string) string {
	parts := strings.SplitN(email, "@", 2)
	if len(parts) != 2 || parts[0] == "" {
		return "***"
	}
	first := []rune(parts[0])
	return string(first[0]) + "***@" + parts[1]
}
func (s *Store) RevokeInvitation(ctx context.Context, actorID int64, invitationID string, admin bool) error {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if admin {
		if err = lockCustomerAdministrator(ctx, tx, actorID); err != nil {
			if errors.Is(err, ErrCustomerForbidden) {
				return ErrInviteForbidden
			}
			return err
		}
	}
	var ownerID int64
	if err = tx.QueryRow(ctx, `SELECT owner_user_id FROM invite_codes WHERE public_id=$1`, invitationID).Scan(&ownerID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}
	if !admin && actorID != ownerID {
		return ErrNotFound
	}
	owner, err := invitationOwnerRow(ctx, tx, ownerID, true)
	if err != nil {
		return err
	}
	if !admin && !activeInvitationOwner(owner) {
		return ErrInviteForbidden
	}
	var revoked *time.Time
	if err = tx.QueryRow(ctx, `SELECT revoked_at FROM invite_codes WHERE public_id=$1 FOR UPDATE`, invitationID).Scan(&revoked); err != nil {
		return err
	}
	if revoked == nil {
		if _, err = tx.Exec(ctx, `UPDATE invite_codes SET revoked_at=NOW() WHERE public_id=$1`, invitationID); err != nil {
			return err
		}
		if admin {
			if err = invitationAudit(ctx, tx, actorID, "invitation.revoke", invitationID, map[string]any{"ownerId": owner.publicID}); err != nil {
				return err
			}
		}
	}
	return tx.Commit(ctx)
}
