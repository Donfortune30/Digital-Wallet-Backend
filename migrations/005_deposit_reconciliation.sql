-- Retry and audit metadata for automatic reconciliation of pending Paystack deposits.
-- Additive only: existing wallet balances, payment statuses and ledger rows are unchanged.
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS reconciliation_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (reconciliation_attempts >= 0),
  ADD COLUMN IF NOT EXISTS reconciliation_next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS reconciliation_last_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciliation_completed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciliation_last_result VARCHAR(32);

CREATE INDEX IF NOT EXISTS payments_reconciliation_due_idx
  ON payments(reconciliation_next_attempt_at, created_at)
  WHERE status = 'pending' AND reconciliation_attempts < 8;
