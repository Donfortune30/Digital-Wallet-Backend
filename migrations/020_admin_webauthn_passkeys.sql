CREATE TABLE IF NOT EXISTS admin_passkeys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key BYTEA NOT NULL,
  counter BIGINT NOT NULL DEFAULT 0 CHECK (counter >= 0),
  transports TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  device_type VARCHAR(32) NOT NULL DEFAULT 'singleDevice',
  backed_up BOOLEAN NOT NULL DEFAULT FALSE,
  name VARCHAR(80) NOT NULL DEFAULT 'Administrator passkey',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS admin_passkeys_user_created_idx
  ON admin_passkeys(user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_webauthn_challenges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  challenge TEXT NOT NULL UNIQUE,
  purpose VARCHAR(16) NOT NULL CHECK (purpose IN ('registration','authentication')),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS admin_webauthn_challenges_lookup_idx
  ON admin_webauthn_challenges(user_id, purpose, expires_at)
  WHERE consumed_at IS NULL;
