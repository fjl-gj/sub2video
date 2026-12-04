package store

import (
	"context"
	"errors"
	"strings"
	"unicode"
	"unicode/utf8"
)

var ErrInvalidProfileDisplayName = errors.New("昵称需为 1–64 个字符，且不能包含控制字符")

// NormalizeProfileDisplayName follows the existing customer display-name limit.
func NormalizeProfileDisplayName(value string) (string, error) {
	value = strings.TrimSpace(value)
	length := utf8.RuneCountInString(value)
	if !utf8.ValidString(value) || length < 1 || length > 64 || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return "", ErrInvalidProfileDisplayName
	}
	return value, nil
}

// UpdateProfile changes only the current identity's display name. The version
// predicate also fences a request racing with a freeze or credential reset.
func (s *Store) UpdateProfile(ctx context.Context, userID int64, tokenVersion int, displayName string) (*User, error) {
	name, err := NormalizeProfileDisplayName(displayName)
	if err != nil {
		return nil, err
	}
	user, err := scanUser(s.Pool.QueryRow(ctx, `
UPDATE users SET display_name=$1, updated_at=NOW()
WHERE id=$2 AND token_version=$3 AND status='active' AND deleted_at IS NULL
RETURNING id, public_id, email, password_hash, display_name, role, status, token_version, email_verified_at, created_at, updated_at
`, name, userID, tokenVersion))
	if errors.Is(err, ErrNotFound) {
		return nil, ErrAuthStateChanged
	}
	if err == nil {
		s.InvalidateUserAuthCache(ctx, userID)
	}
	return user, err
}
