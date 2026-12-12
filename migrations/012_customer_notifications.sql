CREATE TABLE IF NOT EXISTS customer_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event_key VARCHAR(160) NOT NULL,
  category VARCHAR(32) NOT NULL CHECK (category IN ('transaction','security','kyc','account')),
  title VARCHAR(120) NOT NULL,
  message VARCHAR(500) NOT NULL,
  reference VARCHAR(100),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ,
  UNIQUE(user_id,event_key)
);
CREATE INDEX IF NOT EXISTS customer_notifications_user_created_idx
  ON customer_notifications(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS customer_notifications_user_unread_idx
  ON customer_notifications(user_id,created_at DESC) WHERE read_at IS NULL;
