package store

import (
	"context"
	"fmt"
)

// OpsSummary aggregates read-only operational health and reconciliation counts
// for administrator monitoring and alerting without exposing secrets.
type OpsSummary struct {
	ActiveTasks          int64 `json:"activeTasks"`
	ReviewRequiredTasks  int64 `json:"reviewRequiredTasks"`
	WaitingDeliveryTasks int64 `json:"waitingDeliveryTasks"`
	WaitingConfigTasks   int64 `json:"waitingConfigTasks"`
	EnabledSuppliers     int64 `json:"enabledSuppliers"`
	UnhealthyExecutions  int64 `json:"unhealthyExecutions"`
}

func (s *Store) GetOpsSummary(ctx context.Context) (OpsSummary, error) {
	var out OpsSummary
	err := s.Pool.QueryRow(ctx, `
		SELECT
			COUNT(*) FILTER (WHERE status IN ('queued','running') AND trashed_at IS NULL),
			COUNT(*) FILTER (WHERE status = 'running' AND submit_uncertain = TRUE),
			COUNT(*) FILTER (WHERE status = 'running' AND upstream_status = 'WAITING_STORAGE'),
			COUNT(*) FILTER (WHERE status IN ('queued','running') AND upstream_status = 'WAITING_CONFIG')
		FROM generation_tasks`,
	).Scan(
		&out.ActiveTasks,
		&out.ReviewRequiredTasks,
		&out.WaitingDeliveryTasks,
		&out.WaitingConfigTasks,
	)
	if err != nil {
		return out, fmt.Errorf("ops summary tasks: %w", err)
	}
	err = s.Pool.QueryRow(ctx, `
		SELECT
			(SELECT COUNT(*) FROM suppliers WHERE enabled = TRUE),
			(SELECT COUNT(*) FROM supplier_executions WHERE enabled = TRUE AND health_status <> 'healthy')`,
	).Scan(&out.EnabledSuppliers, &out.UnhealthyExecutions)
	if err != nil {
		return out, fmt.Errorf("ops summary supply: %w", err)
	}
	return out, nil
}
