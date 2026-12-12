# MARKPAY transaction PIN format

Customer transaction PINs are four numeric digits. The API validates the format on create, verify, change and password-assisted reset. PINs continue to be stored as bcrypt hashes; the API never returns a PIN or its hash.

Migration `013_transaction_pin_length.sql` marks existing PIN hashes as legacy six-digit PINs and new/reset PINs as four digits. The authenticated PIN status endpoint reports `pinDigits` so the Android app can guide legacy customers through a one-time password-assisted reset.

Customers with a legacy six-digit PIN must reset it using their MARKPAY account password before authorizing a transaction with the new four-digit format. Their existing hash is not exposed or converted. The reset replaces the hash with a fresh bcrypt hash, clears failed attempts and any temporary lock, and records the new four-digit format.

The existing protections remain: five failed attempts trigger a 15-minute lock, and PIN verification/recovery endpoints are rate-limited. Do not log PIN values or include them in receipts, analytics, or notifications.
