package store

import (
	"context"
	"strings"
	"time"
)

// AdminCustomer contains only the account information shown in customer lists.
type AdminCustomer struct {
	ID          string
	Email       string
	DisplayName string
	Role        string
	Status      string
	Balance     float64
	TaskCount   int
	CreatedAt   time.Time
}

func (s *Store) ListAdminCustomersPage(ctx context.Context, page, pageSize int, keyword string) ([]AdminCustomer, int, error) {
	page, pageSize = normalizeAdminPagination(page, pageSize)
	keyword = strings.TrimSpace(keyword)
	const filter = `WHERE u.deleted_at IS NULL AND ($1 = ''
  OR STRPOS(LOWER(u.public_id), LOWER($1)) > 0
  OR STRPOS(LOWER(u.email), LOWER($1)) > 0
  OR STRPOS(LOWER(u.display_name), LOWER($1)) > 0)`
	var total int
	if err := s.Pool.QueryRow(ctx, `SELECT COUNT(*) FROM users u `+filter, keyword).Scan(&total); err != nil {
		return nil, 0, err
	}
	rows, err := s.Pool.Query(ctx, `
SELECT u.public_id, u.email, u.display_name, u.role, u.status,
       COALESCE(w.balance, 0)::float8,
       (SELECT COUNT(*) FROM generation_tasks t WHERE t.user_id = u.id), u.created_at
FROM users u
LEFT JOIN wallets w ON w.user_id = u.id
`+filter+`
ORDER BY u.created_at DESC, u.id DESC LIMIT $2 OFFSET $3`, keyword, pageSize, (page-1)*pageSize)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	items := make([]AdminCustomer, 0, pageSize)
	for rows.Next() {
		var item AdminCustomer
		if err := rows.Scan(&item.ID, &item.Email, &item.DisplayName, &item.Role, &item.Status, &item.Balance, &item.TaskCount, &item.CreatedAt); err != nil {
			return nil, 0, err
		}
		items = append(items, item)
	}
	return items, total, rows.Err()
}
