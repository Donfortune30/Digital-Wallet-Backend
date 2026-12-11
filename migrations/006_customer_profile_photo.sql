ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar_data BYTEA,
  ADD COLUMN IF NOT EXISTS avatar_mime_type VARCHAR(32),
  ADD COLUMN IF NOT EXISTS avatar_updated_at TIMESTAMPTZ;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_avatar_data_pair_check;
ALTER TABLE users ADD CONSTRAINT users_avatar_data_pair_check CHECK (
  (avatar_data IS NULL AND avatar_mime_type IS NULL) OR
  (avatar_data IS NOT NULL AND avatar_mime_type IN ('image/jpeg','image/png','image/webp')
    AND octet_length(avatar_data) BETWEEN 12 AND 2097152)
);
