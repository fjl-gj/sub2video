package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/golang-jwt/jwt/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/sbu2video/backend/internal/config"
	"github.com/sbu2video/backend/internal/mail"
	"github.com/sbu2video/backend/internal/store"
	"golang.org/x/crypto/bcrypt"
)

var (
	ErrInvalidCredentials             = errors.New("invalid credentials")
	ErrEmailExists                    = errors.New("email already exists")
	ErrUserInactive                   = errors.New("user inactive")
	ErrTokenExpired                   = errors.New("token expired")
	ErrTokenInvalid                   = errors.New("token invalid")
	ErrRefreshInvalid                 = errors.New("refresh token invalid")
	ErrVerifyRequired                 = errors.New("verification code required")
	ErrVerifyDisabled                 = errors.New("email verification disabled")
	ErrRegistrationClosed             = errors.New("registration closed")
	ErrRegistrationUnavailable        = errors.New("registration temporarily unavailable")
	ErrRegistrationSessionUnavailable = errors.New("registration completed but session unavailable")
	ErrRegistrationInput              = errors.New("invalid registration input")
	ErrPasswordInput                  = errors.New("密码至少 8 个字符，UTF-8 编码长度最多 72 字节")
)

type Service struct {
	store  *store.Store
	cfg    config.Config
	secret []byte
	Mail   Mailer
}

type Mailer interface {
	SendVerifyCode(ctx context.Context, email, siteName string) error
	VerifyCode(ctx context.Context, email, code string) error
	SendPasswordReset(ctx context.Context, email, siteName, resetBaseURL string) error
	VerifyResetToken(ctx context.Context, email, token string, tokenVersion int) error
	Configured(ctx context.Context) bool
}

type Claims struct {
	UserID       int64  `json:"uid"`
	PublicID     string `json:"pid"`
	Role         string `json:"role"`
	TokenVersion int    `json:"tv"`
	jwt.RegisteredClaims
}

type TokenPair struct {
	AccessToken  string `json:"accessToken"`
	RefreshToken string `json:"refreshToken"`
	ExpiresIn    int64  `json:"expiresIn"`
	TokenType    string `json:"tokenType"`
}

func NewService(st *store.Store, cfg config.Config) *Service {
	return &Service{store: st, cfg: cfg, secret: []byte(cfg.JWTSecret)}
}

func (s *Service) HashPassword(password string) (string, error) {
	b, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	return string(b), err
}

func (s *Service) CheckPassword(hash, password string) bool {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

func (s *Service) Register(ctx context.Context, email, password, displayName, verifyCode string, invitation ...string) (*TokenPair, *store.User, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	displayName = strings.TrimSpace(displayName)
	if displayName == "" {
		displayName = strings.Split(email, "@")[0]
	}
	if email == "" || len(email) > 254 || len(password) < 8 || len(password) > 72 || len(invitation) > 1 || utf8.RuneCountInString(displayName) > 64 {
		return nil, nil, ErrRegistrationInput
	}
	inviteCode := ""
	if len(invitation) == 1 {
		inviteCode = strings.TrimSpace(invitation[0])
	}
	verifyEnabled, err := s.registrationGate(ctx, email, inviteCode)
	if err != nil {
		return nil, nil, err
	}
	if verifyEnabled {
		if strings.TrimSpace(verifyCode) == "" {
			return nil, nil, ErrVerifyRequired
		}
		if s.Mail == nil {
			return nil, nil, ErrRegistrationUnavailable
		}
		if err := s.Mail.VerifyCode(ctx, email, verifyCode); err != nil {
			return nil, nil, err
		}
	}
	exists, err := s.store.EmailExists(ctx, email)
	if err != nil {
		return nil, nil, fmt.Errorf("%w: email check", ErrRegistrationUnavailable)
	}
	if exists {
		return nil, nil, ErrEmailExists
	}
	hash, err := s.HashPassword(password)
	if err != nil {
		return nil, nil, err
	}
	user, err := s.store.RegisterWithInvitation(ctx, email, hash, displayName, displayName+"工作室", inviteCode, verifyEnabled)
	if err != nil {
		var duplicate *pgconn.PgError
		switch {
		case errors.Is(err, store.ErrInviteEmailExists), errors.As(err, &duplicate) && duplicate.Code == "23505" && duplicate.ConstraintName == "uk_users_email_active":
			return nil, nil, ErrEmailExists
		case errors.Is(err, store.ErrInviteRegistrationClosed):
			return nil, nil, ErrRegistrationClosed
		case invitationDomainError(err):
			return nil, nil, err
		default:
			return nil, nil, fmt.Errorf("%w: account transaction", ErrRegistrationUnavailable)
		}
	}
	pair, err := s.issuePair(ctx, user)
	if err != nil {
		// The account/invitation transaction has already committed. A caller
		// should recover by logging in, never by consuming the invitation again.
		return nil, user, ErrRegistrationSessionUnavailable
	}
	return pair, user, err
}

func (s *Service) SendVerifyCode(ctx context.Context, email string, invitation ...string) error {
	email = strings.ToLower(strings.TrimSpace(email))
	if email == "" || len(invitation) > 1 {
		return fmt.Errorf("email required")
	}
	inviteCode := ""
	if len(invitation) == 1 {
		inviteCode = strings.TrimSpace(invitation[0])
	}
	verifyEnabled, err := s.registrationGate(ctx, email, inviteCode)
	if err != nil {
		return err
	}
	if !verifyEnabled {
		return ErrVerifyDisabled
	}
	if s.Mail == nil || !s.Mail.Configured(ctx) {
		return mail.ErrEmailNotConfigured
	}
	exists, err := s.store.EmailExists(ctx, email)
	if err != nil {
		return fmt.Errorf("%w: email check", ErrRegistrationUnavailable)
	}
	if exists {
		return ErrEmailExists
	}
	return s.Mail.SendVerifyCode(ctx, email, "Sub2Video")
}

func invitationDomainError(err error) bool {
	return errors.Is(err, store.ErrInviteInput) || errors.Is(err, store.ErrInviteForbidden) ||
		errors.Is(err, store.ErrInviteInvalid) || errors.Is(err, store.ErrInviteRequired) ||
		errors.Is(err, store.ErrInviteLimit) || errors.Is(err, store.ErrInviteDisabled)
}

// Registration policy is read with errors preserved. A settings/database fault
// must never silently turn invite-only registration into open registration.
func (s *Service) registrationGate(ctx context.Context, email, inviteCode string) (bool, error) {
	settings, err := s.store.GetSettings(ctx, []string{"registration_enabled", "email_verify_enabled"})
	if err != nil {
		return false, fmt.Errorf("%w: settings", ErrRegistrationUnavailable)
	}
	registration, err := registrationBool(settings["registration_enabled"], true)
	if err != nil {
		return false, err
	}
	if !registration {
		return false, ErrRegistrationClosed
	}
	verify, err := registrationBool(settings["email_verify_enabled"], false)
	if err != nil {
		return false, err
	}
	if err := s.store.ValidateRegistrationInvitation(ctx, email, inviteCode); err != nil {
		if errors.Is(err, store.ErrInviteRegistrationClosed) {
			return false, ErrRegistrationClosed
		}
		if invitationDomainError(err) {
			return false, err
		}
		return false, fmt.Errorf("%w: invitation policy", ErrRegistrationUnavailable)
	}
	return verify, nil
}

func registrationBool(value string, fallback bool) (bool, error) {
	switch value {
	case "":
		return fallback, nil
	case "true", "1":
		return true, nil
	case "false", "0":
		return false, nil
	default:
		return false, ErrRegistrationUnavailable
	}
}

func (s *Service) ForgotPassword(ctx context.Context, email string) error {
	email = strings.ToLower(strings.TrimSpace(email))
	if !s.store.SettingBool(ctx, "password_reset_enabled", false) {
		return nil // silent
	}
	if s.Mail == nil {
		return nil
	}
	_, err := s.store.GetUserByEmail(ctx, email)
	if err != nil {
		return nil // silent — don't reveal
	}
	front := "http://192.168.0.107:12000"
	if v, _ := s.store.GetSetting(ctx, "frontend_url"); v != "" {
		front = strings.TrimRight(v, "/")
	}
	resetURL := front + "/auth/reset-password"
	return s.Mail.SendPasswordReset(ctx, email, "Sub2Video", resetURL)
}

func (s *Service) ResetPassword(ctx context.Context, email, token, newPassword string) error {
	email = strings.ToLower(strings.TrimSpace(email))
	if utf8.RuneCountInString(newPassword) < 8 || len(newPassword) > 72 {
		return ErrPasswordInput
	}
	if s.Mail == nil {
		return fmt.Errorf("mail service unavailable")
	}
	user, err := s.store.GetUserByEmail(ctx, email)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return mail.ErrInvalidResetToken
		}
		return err
	}
	if err := s.Mail.VerifyResetToken(ctx, email, token, user.TokenVersion); err != nil {
		return err
	}
	hash, err := s.HashPassword(newPassword)
	if err != nil {
		return err
	}
	// The password and session version change together. Failed transactions
	// retain a usable link, while concurrent uses can commit only once.
	err = s.store.UpdatePasswordHashForVersion(ctx, user.ID, hash, user.TokenVersion)
	if errors.Is(err, store.ErrAuthStateChanged) {
		return mail.ErrInvalidResetToken
	}
	return err
}

func (s *Service) Login(ctx context.Context, email, password string) (*TokenPair, *store.User, error) {
	email = strings.ToLower(strings.TrimSpace(email))
	user, err := s.store.GetUserByEmail(ctx, email)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return nil, nil, ErrInvalidCredentials
		}
		return nil, nil, err
	}
	if !user.IsActive() {
		return nil, nil, ErrUserInactive
	}
	if !s.CheckPassword(user.PasswordHash, password) {
		return nil, nil, ErrInvalidCredentials
	}
	pair, err := s.issuePair(ctx, user)
	return pair, user, err
}

func (s *Service) Refresh(ctx context.Context, refreshToken string) (*TokenPair, error) {
	hash := hashToken(refreshToken)
	user, err := s.store.ConsumeRefreshToken(ctx, hash)
	if err != nil {
		return nil, ErrRefreshInvalid
	}
	if !user.IsActive() {
		return nil, ErrUserInactive
	}
	return s.issuePair(ctx, user)
}

func (s *Service) Logout(ctx context.Context, refreshToken string) error {
	if refreshToken == "" {
		return nil
	}
	return s.store.RevokeRefreshToken(ctx, hashToken(refreshToken))
}

func (s *Service) ValidateAccessToken(tokenString string) (*Claims, error) {
	token, err := jwt.ParseWithClaims(tokenString, &Claims{}, func(t *jwt.Token) (any, error) {
		if t.Method != jwt.SigningMethodHS256 {
			return nil, ErrTokenInvalid
		}
		return s.secret, nil
	})
	if err != nil {
		if errors.Is(err, jwt.ErrTokenExpired) {
			return nil, ErrTokenExpired
		}
		return nil, ErrTokenInvalid
	}
	claims, ok := token.Claims.(*Claims)
	if !ok || !token.Valid {
		return nil, ErrTokenInvalid
	}
	return claims, nil
}

func (s *Service) issuePair(ctx context.Context, user *store.User) (*TokenPair, error) {
	now := time.Now()
	expires := now.Add(s.cfg.AccessTokenTTL)
	claims := Claims{
		UserID:       user.ID,
		PublicID:     user.PublicID,
		Role:         user.Role,
		TokenVersion: user.TokenVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   user.PublicID,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(expires),
			Issuer:    "sub2video",
			Audience:  []string{"client"},
		},
	}
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	access, err := token.SignedString(s.secret)
	if err != nil {
		return nil, err
	}

	refreshRaw, err := randomToken(32)
	if err != nil {
		return nil, err
	}
	refreshExp := now.Add(s.cfg.RefreshTokenTTL)
	if err := s.store.SaveRefreshTokenForVersion(ctx, user.ID, user.TokenVersion, hashToken(refreshRaw), refreshExp); err != nil {
		if errors.Is(err, store.ErrAuthStateChanged) {
			return nil, ErrInvalidCredentials
		}
		return nil, err
	}

	return &TokenPair{
		AccessToken:  access,
		RefreshToken: refreshRaw,
		ExpiresIn:    int64(s.cfg.AccessTokenTTL.Seconds()),
		TokenType:    "Bearer",
	}, nil
}

func hashToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

func randomToken(n int) (string, error) {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}
