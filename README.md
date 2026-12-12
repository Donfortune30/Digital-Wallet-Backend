# Digital Wallet Backend

Private API for the Digital Wallet Android client. This repository contains server code only; never copy secrets or production signing material into source control.

## Current scope
- Health endpoint
- Server-side registration/login with bcrypt password hashes and signed 12-hour JWT sessions
- Authenticated NGN wallet balance endpoint
- Paystack **test-mode** deposit initialization and server-side verification
- Signed webhook validation and idempotent wallet crediting
- PostgreSQL schema/migrations, including an immutable double-entry journal for verified wallet deposits
- Automated, bounded Paystack test-mode reconciliation for older pending deposits with retry backoff and duplicate-credit protection
- Authenticated Nigerian bank directory and instant account-name resolution using Monnify sandbox only (lookup only; no transfers or beneficiary persistence)

This is an integration foundation, not a production-ready financial service. Withdrawals, transfers, airtime, data and bills remain separate workflows. Customer KYC document submission is supported for manual review; approval remains administrator-only. KYC documents are encrypted before database storage. Deposit reconciliation runs automatically in bounded batches in Paystack test mode only. No live funds should be accepted.

## Local setup
1. Use Node.js 20 or newer and PostgreSQL.
2. Copy `.env.example` to `.env` and set a private database URL, a random JWT secret (32+ characters), a dedicated base64-encoded 32-byte KYC_DOCUMENT_ENCRYPTION_KEY, Paystack test credentials for deposits, and Monnify sandbox API credentials for bank verification.
3. Install dependencies with `npm install`.
4. Run `npm run db:migrate`.
5. Run `npm run dev`; health check: `GET /health`.

## Paystack deposits
- Use only test credentials while developing: `sk_test_...` and test webhook signing secret `whsec_...`.
- Keep both values in the hosting provider's secret environment settings, never in Android code, GitHub, logs, or chat.
- Configure the Paystack test webhook URL as `https://YOUR_API_HOST/v1/webhooks/paystack`.
- The server verifies the webhook signature on the original raw body and independently calls Paystack's verify endpoint before crediting.
- The expected amount and currency must match the server-side pending payment record. Duplicate webhook/verify deliveries cannot credit twice.
- The current code deliberately refuses live `sk_live_` keys. Verified test deposits are recorded as balanced debit/credit journal entries in the backend; journal rows are immutable and database-enforced to balance. This is a ledger foundation, not authorization to accept live customer funds.

## API
- `GET /health`
- `POST /v1/auth/register` — `{ fullName, email, phone, password }`
- `POST /v1/auth/login` — `{ identifier, password }`
- `GET /v1/wallet` — Bearer token
- `GET /v1/banks` — Bearer token; Nigerian bank names and provider bank codes fetched from Monnify
- `POST /v1/bank-accounts/resolve` — Bearer token, `{ accountNumber, bankCode }`; requires a 10-digit NUBAN and returns the Monnify-confirmed account name without storing the account
- `POST /v1/payments/paystack/initialize` — Bearer token, `{ amountKobo }`
- `POST /v1/payments/paystack/verify` — Bearer token, `{ reference }`
- `POST /v1/webhooks/paystack` — Paystack only, signature required

Amounts are integer kobo. Minimum funding amount is ₦100. API returns a checkout URL; the Android client should open it in a secure browser/custom tab and then ask the backend to verify the returned reference. Never credit based on the Android redirect alone.

## Deployment
Set `DATABASE_URL`, `JWT_SECRET`, `KYC_DOCUMENT_ENCRYPTION_KEY`, Paystack test credentials for deposits, and `MONNIFY_API_KEY` plus `MONNIFY_SECRET_KEY` for bank verification as secret environment variables on the backend service. Generate the KYC key with `openssl rand -base64 32`; keep it private and backed up. Never rotate or lose it without a planned document re-encryption process. KYC submissions fail closed until this key is configured. Keep secrets server-side only. Do not provision paid infrastructure without explicit approval. For this implementation, use Monnify sandbox credentials (API key beginning `MK_TEST_`) and the fixed sandbox API host.

## Bank account verification — Monnify sandbox
- Both `GET /v1/banks` and `POST /v1/bank-accounts/resolve` use Monnify only. Paystack and Flutterwave are not called by these routes.
- The backend authenticates with Monnify's Basic-auth login endpoint, caches the short-lived bearer token in memory until shortly before expiry, and calls Monnify's bank directory and v2 account name-enquiry endpoint.
- Only the Monnify sandbox host is configured; live credentials and live endpoints are not accepted by this implementation.
- The bank code returned by Monnify is passed unchanged to name enquiry. Account number and bank code returned by the provider must exactly match the request before an account name is accepted.
- Account resolution is rate-limited to 8 requests per minute per client. Provider outages and malformed responses fail closed; logs contain only a safe failure category, never credentials or account details.
- Every new lookup performs a fresh provider lookup; no 24-hour verification cache is used. Account numbers are not logged or persisted. No beneficiary is created or saved.
- This is an account-name lookup only. It does not create a transfer recipient, initiate a transfer, debit a wallet, or authorize a withdrawal.
- Paystack remains in place only for the existing test-mode deposit and reconciliation flows; those flows are unchanged.

## Customer KYC documents
- `GET /v1/me/kyc` returns only the authenticated customer's submission statuses.
- `POST /v1/me/kyc` accepts a raw PDF, JPEG, PNG or WebP document up to 5 MB and an `X-KYC-Document-Type` header (`national_id`, `passport`, `drivers_license` or `voters_card`).
- `GET /v1/admin/kyc/:id/document` is administrator-only and returns the document as a private attachment; each access is audit logged.
- File signatures are validated and documents are encrypted with AES-256-GCM before PostgreSQL storage. The encryption key is held only in hosting secrets. Customers remain pending until an administrator explicitly approves or rejects the submission. No automated identity decision is made.
