ALTER TABLE users
  ADD COLUMN IF NOT EXISTS transaction_pin_hash TEXT,
  ADD COLUMN IF NOT EXISTS transaction_pin_failed_attempts SMALLINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS transaction_pin_locked_until TIMESTAMPTZ;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_transaction_pin_failed_attempts_check;
ALTER TABLE users ADD CONSTRAINT users_transaction_pin_failed_attempts_check
  CHECK (transaction_pin_failed_attempts BETWEEN 0 AND 5);

CREATE INDEX IF NOT EXISTS users_transaction_pin_lock_idx
  ON users(transaction_pin_locked_until)
  WHERE transaction_pin_locked_until IS NOT NULL;
