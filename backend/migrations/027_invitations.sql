-- Registration invitations are independent of wallet redemption codes.
CREATE TABLE IF NOT EXISTS invite_codes (
  id BIGSERIAL PRIMARY KEY,
  public_id VARCHAR(40) NOT NULL UNIQUE,
  code_hash CHAR(64) NOT NULL UNIQUE,
  masked_code VARCHAR(32) NOT NULL,
  owner_user_id BIGINT NOT NULL REFERENCES users(id),
  source VARCHAR(8) NOT NULL CHECK (source IN ('admin','user')),
  label VARCHAR(100) NOT NULL DEFAULT '',
  bound_email VARCHAR(255) NOT NULL DEFAULT '',
  max_uses INT NOT NULL CHECK (max_uses BETWEEN 1 AND 100),
  used_count INT NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
  credit NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (credit >= 0 AND credit <= 10000),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (source <> 'user' OR max_uses = 1)
);
CREATE INDEX IF NOT EXISTS idx_invite_codes_owner_created ON invite_codes(owner_user_id,created_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS invite_code_uses (
  id BIGSERIAL PRIMARY KEY,
  invite_id BIGINT NOT NULL REFERENCES invite_codes(id),
  user_id BIGINT NOT NULL UNIQUE REFERENCES users(id),
  credit NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (credit >= 0 AND credit <= 10000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(invite_id,user_id)
);
CREATE INDEX IF NOT EXISTS idx_invite_code_uses_invite ON invite_code_uses(invite_id,created_at DESC,id DESC);
-- Defaults preserve existing registration behavior and do not enable referrals.
INSERT INTO settings(key,value) VALUES
 ('invite_required','false'),
 ('user_invites_enabled','false'),
 ('user_invite_limit','3'),
 ('user_invite_credit','0'),
 ('user_invite_days','7')
ON CONFLICT(key) DO NOTHING;
