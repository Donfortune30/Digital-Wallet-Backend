-- Durable, idempotent bill-payment intent and provider lifecycle records.
-- No wallet debit or provider vending is performed by this migration.
CREATE TABLE IF NOT EXISTS bill_payment_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  idempotency_key VARCHAR(128) NOT NULL,
  request_fingerprint CHAR(64) NOT NULL,
  provider VARCHAR(24) NOT NULL DEFAULT 'monnify' CHECK (provider IN ('monnify')),
  environment VARCHAR(8) NOT NULL CHECK (environment IN ('SANDBOX','LIVE')),
  product_code VARCHAR(100) NOT NULL,
  customer_reference_hash CHAR(64) NOT NULL,
  amount_kobo BIGINT NOT NULL CHECK (amount_kobo > 0),
  currency CHAR(3) NOT NULL DEFAULT 'NGN' CHECK (currency = 'NGN'),
  status VARCHAR(16) NOT NULL DEFAULT 'created'
    CHECK (status IN ('created','validated','submitted','pending','succeeded','failed','reversed')),
  provider_reference VARCHAR(128),
  validation_reference VARCHAR(128),
  provider_response_code VARCHAR(64),
  failure_code VARCHAR(64),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  UNIQUE(user_id,idempotency_key),
  UNIQUE(provider,environment,provider_reference)
);
CREATE INDEX IF NOT EXISTS bill_payment_transactions_pending_idx
  ON bill_payment_transactions(updated_at)
  WHERE status IN ('submitted','pending');
CREATE INDEX IF NOT EXISTS bill_payment_transactions_user_created_idx
  ON bill_payment_transactions(user_id,created_at DESC);

CREATE TABLE IF NOT EXISTS bill_payment_transaction_events (
  id BIGSERIAL PRIMARY KEY,
  transaction_id UUID NOT NULL REFERENCES bill_payment_transactions(id) ON DELETE RESTRICT,
  event_type VARCHAR(32) NOT NULL,
  from_status VARCHAR(16),
  to_status VARCHAR(16) NOT NULL,
  provider_reference VARCHAR(128),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS bill_payment_events_transaction_idx
  ON bill_payment_transaction_events(transaction_id,created_at);

CREATE OR REPLACE FUNCTION prevent_bill_payment_event_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Bill payment transaction events are immutable';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS bill_payment_events_immutable ON bill_payment_transaction_events;
CREATE TRIGGER bill_payment_events_immutable
BEFORE UPDATE OR DELETE ON bill_payment_transaction_events
FOR EACH ROW EXECUTE FUNCTION prevent_bill_payment_event_mutation();

-- Transactions may only advance through the provider lifecycle. A terminal
-- success/failure can only become reversed through an explicit compensating event.
CREATE OR REPLACE FUNCTION enforce_bill_payment_transition() RETURNS trigger AS $$
BEGIN
  IF OLD.status = NEW.status THEN RETURN NEW; END IF;
  IF NOT (
    (OLD.status='created' AND NEW.status IN ('validated','failed')) OR
    (OLD.status='validated' AND NEW.status IN ('submitted','failed')) OR
    (OLD.status='submitted' AND NEW.status IN ('pending','succeeded','failed')) OR
    (OLD.status='pending' AND NEW.status IN ('succeeded','failed')) OR
    (OLD.status IN ('succeeded','failed') AND NEW.status='reversed')
  ) THEN
    RAISE EXCEPTION 'Invalid bill payment state transition: % -> %', OLD.status, NEW.status;
  END IF;
  NEW.updated_at := NOW();
  IF NEW.status IN ('succeeded','failed','reversed') THEN NEW.completed_at := NOW(); END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS bill_payment_transition_guard ON bill_payment_transactions;
CREATE TRIGGER bill_payment_transition_guard
BEFORE UPDATE OF status ON bill_payment_transactions
FOR EACH ROW EXECUTE FUNCTION enforce_bill_payment_transition();
