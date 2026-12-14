-- Bind each short-lived customer validation to the exact service category and biller selected.
ALTER TABLE bill_payment_customer_validations
  ADD COLUMN IF NOT EXISTS category_code VARCHAR(80),
  ADD COLUMN IF NOT EXISTS biller_code VARCHAR(80);

CREATE INDEX IF NOT EXISTS bill_payment_customer_validations_service_idx
  ON bill_payment_customer_validations(category_code, biller_code, product_code, expires_at DESC);

ALTER TABLE bill_payment_transactions
  ADD COLUMN IF NOT EXISTS category_code VARCHAR(80),
  ADD COLUMN IF NOT EXISTS biller_code VARCHAR(80);

CREATE INDEX IF NOT EXISTS bill_payment_transactions_service_idx
  ON bill_payment_transactions(category_code, biller_code, created_at DESC);
