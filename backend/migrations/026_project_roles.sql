-- Stable creator-owned character identities are independent of canvas state,
-- shot order and the per-generation Picture/Audio/speaker ordinals.
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS role_bindings JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(role_bindings) = 'array' AND jsonb_array_length(role_bindings) <= 30),
  ADD COLUMN IF NOT EXISTS role_bindings_revision BIGINT NOT NULL DEFAULT 0
    CHECK (role_bindings_revision >= 0);
