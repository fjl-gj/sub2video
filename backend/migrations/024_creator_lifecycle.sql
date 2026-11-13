ALTER TABLE users ADD COLUMN IF NOT EXISTS trash_retention_days SMALLINT NOT NULL DEFAULT 30 CHECK (trash_retention_days BETWEEN 1 AND 365);

ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS trash_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS purged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS purge_objects JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Existing trash predates configurable retention: start a fresh grace period.
UPDATE projects SET trash_expires_at=NOW()+INTERVAL '30 days'
WHERE trashed_at IS NOT NULL AND trash_expires_at IS NULL;

ALTER TABLE generation_tasks
  ADD COLUMN IF NOT EXISTS trashed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS trash_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS purged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS purge_objects JSONB NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_creator_task_trash ON generation_tasks(user_id,trashed_at) WHERE trashed_at IS NOT NULL AND purged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_creator_project_expiry ON projects(trash_expires_at) WHERE trashed_at IS NOT NULL AND purged_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_creator_task_expiry ON generation_tasks(trash_expires_at) WHERE trashed_at IS NOT NULL AND purged_at IS NULL;
