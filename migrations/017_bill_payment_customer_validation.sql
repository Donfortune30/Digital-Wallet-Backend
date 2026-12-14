-- Store short-lived, owner-bound customer validations before preparing a bill-payment intent.
-- No wallet debit, provider vend, or customer identifier is stored in clear text.
CREATE TABLE IF NOT EXISTS bill_payment_customer_validations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  product_code VARCHAR(100) NOT NULL,
  customer_reference_hash CHAR(64) NOT NULL,
  validation_reference VARCHAR(128) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
  consumed_by_transaction_id UUID UNIQUE REFERENCES bill_payment_transactions(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS bill_payment_customer_validations_owner_idx
  ON bill_payment_customer_validations(user_id, product_code, expires_at DESC);

CREATE INDEX IF NOT EXISTS bill_payment_customer_validations_expiry_idx
  ON bill_payment_customer_validations(expires_at)
  WHERE consumed_by_transaction_id IS NULL;
