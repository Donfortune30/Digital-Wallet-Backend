ALTER TABLE users
  ADD COLUMN IF NOT EXISTS transaction_pin_digits SMALLINT;

UPDATE users
SET transaction_pin_digits = CASE
  WHEN transaction_pin_hash IS NULL THEN NULL
  ELSE 6
END
WHERE transaction_pin_digits IS NULL;

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_transaction_pin_digits_check;

ALTER TABLE users
  ADD CONSTRAINT users_transaction_pin_digits_check
  CHECK (transaction_pin_digits IS NULL OR transaction_pin_digits IN (4, 6));
