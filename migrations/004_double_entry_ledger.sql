-- Immutable double-entry journal for wallet funding.
-- Existing wallet balances remain intact; this migration does not change customer funds.
CREATE TABLE IF NOT EXISTS ledger_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_code VARCHAR(100) NOT NULL UNIQUE,
  account_type VARCHAR(32) NOT NULL CHECK (account_type IN ('customer_wallet','provider_clearing')),
  user_id UUID REFERENCES users(id) ON DELETE RESTRICT,
  currency CHAR(3) NOT NULL DEFAULT 'NGN',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (
    (account_type = 'customer_wallet' AND user_id IS NOT NULL) OR
    (account_type = 'provider_clearing' AND user_id IS NULL)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS ledger_accounts_customer_user_idx
  ON ledger_accounts(user_id) WHERE user_id IS NOT NULL;

INSERT INTO ledger_accounts(account_code,account_type,currency)
VALUES ('paystack_clearing_ngn','provider_clearing','NGN')
ON CONFLICT (account_code) DO NOTHING;

INSERT INTO ledger_accounts(account_code,account_type,user_id,currency)
SELECT 'customer_wallet:' || user_id::text,'customer_wallet',user_id,currency
FROM wallets
ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION create_customer_ledger_account() RETURNS trigger AS $$
BEGIN
  INSERT INTO ledger_accounts(account_code,account_type,user_id,currency)
  VALUES ('customer_wallet:' || NEW.id::text,'customer_wallet',NEW.id,'NGN')
  ON CONFLICT DO NOTHING;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS users_create_ledger_account ON users;
CREATE TRIGGER users_create_ledger_account
AFTER INSERT ON users
FOR EACH ROW EXECUTE FUNCTION create_customer_ledger_account();

CREATE TABLE IF NOT EXISTS ledger_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reference VARCHAR(64) NOT NULL UNIQUE,
  source_type VARCHAR(40) NOT NULL,
  source_reference VARCHAR(100) NOT NULL,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  currency CHAR(3) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(source_type,source_reference)
);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES ledger_batches(id) ON DELETE RESTRICT,
  account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
  direction VARCHAR(6) NOT NULL CHECK (direction IN ('debit','credit')),
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  currency CHAR(3) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ledger_entries_account_created_idx
  ON ledger_entries(account_id,created_at DESC);
CREATE INDEX IF NOT EXISTS ledger_entries_batch_idx ON ledger_entries(batch_id);

CREATE OR REPLACE FUNCTION enforce_balanced_ledger_batch() RETURNS trigger AS $$
DECLARE
  debit_total NUMERIC;
  credit_total NUMERIC;
  entry_count INTEGER;
  batch_currency CHAR(3);
  currency_count INTEGER;
  target_batch_id UUID;
BEGIN
  IF TG_TABLE_NAME = 'ledger_batches' THEN
    target_batch_id := NEW.id;
  ELSE
    target_batch_id := NEW.batch_id;
  END IF;
  SELECT currency INTO batch_currency FROM ledger_batches WHERE id = target_batch_id;
  SELECT
    COALESCE(SUM(amount_kobo) FILTER (WHERE direction = 'debit'),0),
    COALESCE(SUM(amount_kobo) FILTER (WHERE direction = 'credit'),0),
    COUNT(*),
    COUNT(DISTINCT currency)
  INTO debit_total,credit_total,entry_count,currency_count
  FROM ledger_entries WHERE batch_id = target_batch_id;

  IF entry_count < 2 OR debit_total <> credit_total OR currency_count <> 1 OR
     EXISTS (SELECT 1 FROM ledger_entries WHERE batch_id=target_batch_id AND currency<>batch_currency) THEN
    RAISE EXCEPTION 'Ledger batch must contain at least two balanced entries in one currency';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_batch_balance_check ON ledger_entries;
CREATE CONSTRAINT TRIGGER ledger_batch_balance_check
AFTER INSERT ON ledger_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_balanced_ledger_batch();

DROP TRIGGER IF EXISTS ledger_batch_nonempty_check ON ledger_batches;
CREATE CONSTRAINT TRIGGER ledger_batch_nonempty_check
AFTER INSERT ON ledger_batches
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION enforce_balanced_ledger_batch();

CREATE OR REPLACE FUNCTION prevent_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Posted ledger records are immutable';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER ledger_entries_immutable
BEFORE UPDATE OR DELETE ON ledger_entries
FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();

DROP TRIGGER IF EXISTS ledger_batches_immutable ON ledger_batches;
CREATE TRIGGER ledger_batches_immutable
BEFORE UPDATE OR DELETE ON ledger_batches
FOR EACH ROW EXECUTE FUNCTION prevent_ledger_mutation();
