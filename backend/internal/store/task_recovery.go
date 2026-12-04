package store

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
)

func isRecoveryAction(action string) bool {
	return action == "continue" || action == "retry_delivery" || action == "refund_accepted"
}

func validateRecoveryInput(in *TaskReconciliationInput) error {
	if in.UpstreamTaskID != "" {
		return ErrReconciliationInput
	}
	if _, err := time.Parse(time.RFC3339Nano, in.RecoveryVersion); err != nil {
		return ErrReconciliationInput
	}
	return nil
}

func taskRecoveryActions(status, upstreamStatus, mode, upstreamID, reason string, uncertain bool) []string {
	actions := []string{}
	if status == "running" && uncertain {
		if mode == "provider" && upstreamID != "" && upstreamStatus == "EXECUTION_REVIEW" {
			return []string{"continue", "refund_accepted"}
		}
		if mode == "image_api" && (upstreamStatus == "DELIVERY_REVIEW" || upstreamStatus == "SUBMIT_UNKNOWN") {
			// A successful response may have reached disk before its database
			// record failed. The handler checks the task-owned file on recovery.
			actions = append(actions, "retry_delivery")
			return append(actions, "refund_accepted")
		}
	}
	if status == "failed" && mode == "provider" && upstreamID != "" &&
		(reason == "供应商执行超时" || reason == "对象存储交付等待超时") {
		return []string{"continue"}
	}
	return actions
}

// HoldTaskForExecutionReview runs after the final bounded poll. A task that
// completed or failed during that poll cannot be changed by this update.
func (s *Store) HoldTaskForExecutionReview(ctx context.Context, taskID int64, claimToken string) error {
	_, err := s.Pool.Exec(ctx, `WITH held AS (
 UPDATE generation_tasks SET upstream_status='EXECUTION_REVIEW',submit_uncertain=TRUE,
 fail_reason='执行或交付超过等待期限，请管理员核对上游结果',
 claim_token='',claimed_at=NULL,claim_expires_at=NULL,next_poll_at=NULL,updated_at=NOW()
 WHERE id=$1 AND status='running' AND execution_mode='provider' AND upstream_task_id<>''
 AND claim_token=$2 AND NOT submit_uncertain AND execution_deadline<=NOW()
 RETURNING id,execution_type,provider_request_id
)
INSERT INTO provider_task_events(task_id,event_type,execution_type,provider_request_id,upstream_status,detail)
SELECT id,'recovery_required',execution_type,provider_request_id,'EXECUTION_REVIEW',
'{"reason":"deadline_reached_after_final_poll"}'::jsonb FROM held`, taskID, claimToken)
	return err
}

// recoverTask preserves historical refunds. Continuing an already refunded
// timeout only recovers delivery and never charges or submits generation again.
func (s *Store) recoverTask(ctx context.Context, actorID int64, publicID string, in TaskReconciliationInput) (*TaskReconciliationResult, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	if err := lockCustomerAdministrator(ctx, tx, actorID); err != nil {
		if errors.Is(err, ErrCustomerForbidden) {
			return nil, ErrReconciliationForbidden
		}
		return nil, err
	}
	var ownerID int64
	if err := tx.QueryRow(ctx, `SELECT user_id FROM generation_tasks WHERE public_id=$1`, publicID).Scan(&ownerID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	// Match task creation's user trash lock before the task row lock. In
	// particular, a terminal legacy task cannot be resumed after its project
	// has already passed the "no active tasks" deletion check.
	if err := lockTrash(ctx, tx, ownerID); err != nil {
		return nil, err
	}
	var id int64
	var status, upstreamStatus, mode, upstreamID, reason string
	var uncertain bool
	var updated time.Time
	var cost float64
	err = tx.QueryRow(ctx, `SELECT id,status,upstream_status,execution_mode,upstream_task_id,
fail_reason,submit_uncertain,updated_at,cost::float8
FROM generation_tasks t WHERE public_id=$1 AND trashed_at IS NULL AND purged_at IS NULL
AND NOT EXISTS(SELECT 1 FROM projects p WHERE p.user_id=t.user_id AND p.public_id=`+taskProjectSQL("t.")+` AND (p.trashed_at IS NOT NULL OR p.purged_at IS NOT NULL))
FOR UPDATE`, publicID).Scan(&id, &status, &upstreamStatus, &mode, &upstreamID, &reason, &uncertain, &updated, &cost)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	var previous []byte
	err = tx.QueryRow(ctx, `SELECT details FROM admin_audit_logs WHERE action='task.recovery'
AND target_type='task' AND target_id=$1 AND details->>'recoveryVersion'=$2 ORDER BY id DESC LIMIT 1`, publicID, in.RecoveryVersion).Scan(&previous)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	if len(previous) != 0 {
		var saved struct {
			Action string  `json:"action"`
			Refund float64 `json:"refund"`
		}
		if err := json.Unmarshal(previous, &saved); err != nil {
			return nil, err
		}
		if saved.Action != in.Action {
			return nil, ErrReconciliationConflict
		}
		return &TaskReconciliationResult{Task: map[string]any{"id": publicID, "status": statusCN(status), "upstreamStatus": upstreamStatus}, Refund: saved.Refund, AlreadyResolved: true}, tx.Commit(ctx)
	}
	expected, _ := time.Parse(time.RFC3339Nano, in.RecoveryVersion)
	if !updated.Equal(expected) || !slices.Contains(taskRecoveryActions(status, upstreamStatus, mode, upstreamID, reason, uncertain), in.Action) {
		return nil, ErrReconciliationConflict
	}
	refund := float64(0)
	switch in.Action {
	case "continue":
		err = tx.QueryRow(ctx, `UPDATE generation_tasks SET status='running',upstream_status=CASE WHEN result_url<>'' THEN 'WAITING_STORAGE' ELSE 'RECONCILED' END,
submit_uncertain=FALSE,claim_token='',claimed_at=NULL,claim_expires_at=NULL,next_poll_at=NOW(),
execution_deadline=NOW()+INTERVAL '30 minutes',completed_at=NULL,fail_reason='',updated_at=NOW() WHERE id=$1 RETURNING upstream_status`, id).Scan(&upstreamStatus)
		status = "running"
	case "retry_delivery":
		if in.ImageDelivery == nil {
			return nil, ErrReconciliationConflict
		}
		metadata, marshalErr := json.Marshal([]ImageResult{in.ImageDelivery.Result})
		if marshalErr != nil {
			return nil, marshalErr
		}
		_, err = tx.Exec(ctx, `UPDATE generation_tasks SET upstream_status='WAITING_STORAGE',submit_uncertain=FALSE,
image_spool_path=$2,image_results=$3::jsonb,
claim_token='',claimed_at=NULL,claim_expires_at=NOW()-INTERVAL '1 second',next_poll_at=NOW(),
execution_deadline=NOW()+INTERVAL '1 hour',fail_reason='',updated_at=NOW() WHERE id=$1`, id, in.ImageDelivery.Path, string(metadata))
		upstreamStatus = "WAITING_STORAGE"
	case "refund_accepted":
		if err := retainImageSpoolForCleanup(ctx, tx, id, in.ImageDelivery); err != nil {
			return nil, err
		}
		var alreadyRefunded bool
		if err = tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM wallet_ledger WHERE ref_type='task' AND ref_id=$1 AND type='task_refund')`, publicID).Scan(&alreadyRefunded); err != nil {
			return nil, err
		}
		err = failTaskUpstreamTx(ctx, tx, id, "管理员核对：取消交付并退款，上游可能已产生费用", "")
		if err == nil {
			_, err = tx.Exec(ctx, `UPDATE generation_tasks SET submit_uncertain=FALSE,claim_token='' WHERE id=$1`, id)
		}
		if !alreadyRefunded {
			refund = cost
		}
		status, upstreamStatus = "failed", "FAILED"
	}
	if err != nil {
		return nil, err
	}
	details, err := json.Marshal(map[string]any{"action": in.Action, "recoveryVersion": in.RecoveryVersion, "evidence": in.Evidence, "confirmed": in.Confirmed, "refund": refund})
	if err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO admin_audit_logs(public_id,actor_user_id,action,target_type,target_id,details)
VALUES($1,$2,'task.recovery','task',$3,$4::jsonb)`, NewAuditID(), actorID, publicID, string(details)); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO provider_task_events(task_id,event_type,execution_type,provider_request_id,upstream_status,detail)
SELECT id,'recovery_resolved',execution_type,provider_request_id,upstream_status,$2::jsonb FROM generation_tasks WHERE id=$1`, id, string(details)); err != nil {
		return nil, err
	}
	if err = tx.Commit(ctx); err != nil {
		return nil, err
	}
	return &TaskReconciliationResult{Task: map[string]any{"id": publicID, "status": statusCN(status), "upstreamStatus": upstreamStatus}, Refund: refund}, nil
}

type ImageDeliveryRecovery struct {
	Path   string
	Result ImageResult
}

// The handler may find a task-owned file whose earlier database write was
// lost. Register it in the refund transaction so terminal cleanup can retry.
func retainImageSpoolForCleanup(ctx context.Context, tx pgx.Tx, id int64, delivery *ImageDeliveryRecovery) error {
	if delivery == nil || delivery.Path == "" {
		return nil
	}
	_, err := tx.Exec(ctx, `UPDATE generation_tasks SET image_spool_path=$2
WHERE id=$1 AND task_kind='image' AND image_spool_path=''`, id, delivery.Path)
	return err
}

func (s *Store) MarkImageDeliveryReview(ctx context.Context, t *ImageTask, requestID, reason string) error {
	metadata, err := json.Marshal(t.Results)
	if err != nil {
		return err
	}
	usage := t.Usage
	if len(usage) == 0 {
		usage = json.RawMessage(`{}`)
	}
	_, err = s.Pool.Exec(ctx, `WITH held AS (
 UPDATE generation_tasks SET upstream_status='DELIVERY_REVIEW',submit_uncertain=TRUE,
 image_spool_path=COALESCE(NULLIF($3,''),image_spool_path),
 image_results=CASE WHEN $3<>'' THEN $4::jsonb ELSE image_results END,
 provider_request_id=COALESCE(NULLIF($5,''),provider_request_id),fail_reason=$6,cost_snapshot=$7::jsonb,
 claim_token='',claimed_at=NULL,claim_expires_at=NULL,next_poll_at=NULL,updated_at=NOW()
 WHERE id=$1 AND task_kind='image' AND status='running' AND claim_token=$2
 RETURNING id,execution_type,provider_request_id
)
INSERT INTO provider_task_events(task_id,event_type,execution_type,provider_request_id,upstream_status,detail)
SELECT id,'recovery_required',execution_type,provider_request_id,'DELIVERY_REVIEW',
jsonb_build_object('reason',$6::text) FROM held`, t.InternalID, t.ClaimToken, t.SpoolPath, string(metadata), requestID, reason, string(usage))
	return err
}
