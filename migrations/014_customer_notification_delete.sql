ALTER TABLE customer_notifications ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS customer_notifications_user_visible_idx
  ON customer_notifications(user_id,created_at DESC) WHERE deleted_at IS NULL;
