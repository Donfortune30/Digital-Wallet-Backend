ALTER TABLE kyc_submissions
  ADD COLUMN IF NOT EXISTS document_ciphertext BYTEA,
  ADD COLUMN IF NOT EXISTS document_nonce BYTEA,
  ADD COLUMN IF NOT EXISTS document_auth_tag BYTEA,
  ADD COLUMN IF NOT EXISTS document_mime_type VARCHAR(40),
  ADD COLUMN IF NOT EXISTS document_size_bytes INTEGER;

ALTER TABLE kyc_submissions
  DROP CONSTRAINT IF EXISTS kyc_document_encryption_fields_check;
ALTER TABLE kyc_submissions
  ADD CONSTRAINT kyc_document_encryption_fields_check CHECK (
    (document_ciphertext IS NULL AND document_nonce IS NULL AND document_auth_tag IS NULL
      AND document_mime_type IS NULL AND document_size_bytes IS NULL)
    OR
    (document_ciphertext IS NOT NULL AND octet_length(document_nonce)=12
      AND octet_length(document_auth_tag)=16
      AND document_mime_type IN ('application/pdf','image/jpeg','image/png','image/webp')
      AND document_size_bytes BETWEEN 16 AND 5242880)
  );

CREATE INDEX IF NOT EXISTS kyc_user_submitted_idx
  ON kyc_submissions(user_id, submitted_at DESC);
