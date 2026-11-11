ALTER TABLE generation_tasks
  ADD COLUMN IF NOT EXISTS task_kind VARCHAR(16) NOT NULL DEFAULT 'video',
  ADD COLUMN IF NOT EXISTS image_params JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS image_results JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS image_request_hash VARCHAR(64) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS image_spool_path TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_image_dispatch ON generation_tasks(created_at, id)
  WHERE task_kind='image' AND status IN ('queued','running');

CREATE TABLE IF NOT EXISTS project_canvases (
  project_id BIGINT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  document JSONB NOT NULL DEFAULT '{"nodes":[],"viewport":{"x":0,"y":0,"zoom":1}}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
