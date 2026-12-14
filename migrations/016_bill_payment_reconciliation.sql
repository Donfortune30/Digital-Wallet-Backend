-- Retry scheduling for provider status checks only; this never creates a new vend.
ALTER TABLE bill_payment_transactions
  ADD COLUMN IF NOT EXISTS reconciliation_attempts INTEGER NOT NULL DEFAULT 0
    CHECK (reconciliation_attempts >= 0),
  ADD COLUMN IF NOT EXISTS reconciliation_next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ADD COLUMN IF NOT EXISTS reconciliation_last_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reconciliation_last_result VARCHAR(32);

CREATE INDEX IF NOT EXISTS bill_payment_reconciliation_due_idx
  ON bill_payment_transactions(reconciliation_next_attempt_at, updated_at)
  WHERE status IN ('submitted','pending') AND provider_reference IS NOT NULL;

COMMENT ON COLUMN bill_payment_transactions.provider_reference IS
  'Merchant-supplied vend reference used for Monnify status requery; never a customer identifier.';
