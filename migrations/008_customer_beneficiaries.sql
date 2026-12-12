CREATE TABLE IF NOT EXISTS customer_beneficiaries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bank_code VARCHAR(10) NOT NULL,
  bank_name VARCHAR(120) NOT NULL,
  account_fingerprint CHAR(64) NOT NULL,
  account_ciphertext BYTEA NOT NULL,
  account_nonce BYTEA NOT NULL CHECK (octet_length(account_nonce)=12),
  account_auth_tag BYTEA NOT NULL CHECK (octet_length(account_auth_tag)=16),
  account_last4 CHAR(4) NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT customer_beneficiaries_user_fingerprint_unique UNIQUE(user_id, account_fingerprint)
);

CREATE INDEX IF NOT EXISTS customer_beneficiaries_user_created_idx
  ON customer_beneficiaries(user_id, created_at DESC);
