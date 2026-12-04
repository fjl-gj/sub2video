-- A model/mode policy may explicitly pin one existing supplier execution.
-- NULL preserves automatic cost-based routing for all existing policies.
ALTER TABLE mode_model_policies
  ADD COLUMN IF NOT EXISTS preferred_execution_id BIGINT NULL
    REFERENCES supplier_executions(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0);

INSERT INTO schema_migrations(version) VALUES ('025_model_execution_selection')
ON CONFLICT (version) DO NOTHING;
