-- Issuance facts and cancellation fences must remain durable. They serialize
-- through the existing administrator lock and never contain the bearer code.
CREATE INDEX IF NOT EXISTS idx_redeem_issuance_actor_recent
  ON admin_audit_logs(actor_user_id,id DESC)
  WHERE action IN ('redeem_code.issue','redeem_code.issue.resolve') AND details ? 'requestId';

CREATE UNIQUE INDEX IF NOT EXISTS uk_redeem_issuance_request_action
  ON admin_audit_logs(actor_user_id,(details->>'requestId'),action)
  WHERE action IN ('redeem_code.issue','redeem_code.issue.resolve') AND details ? 'requestId';
