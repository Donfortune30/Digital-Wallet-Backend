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
- Authenticated Nigerian bank directory and instant account-name resolution using Flutterwave test mode only (lookup only; no transfers or beneficiary persistence)

This is an integration foundation, not a production-ready financial service. Withdrawals, transfers, airtime, data, bills, KYC, admin operations and customer support are not implemented yet. Deposit reconciliation runs automatically in bounded batches in Paystack test mode only. No live funds should be accepted.

## Local setup
1. Use Node.js 20 or newer and PostgreSQL.
2. Copy `.env.example` to `.env` and set a private database URL, a random JWT secret (32+ characters), Paystack test credentials for deposits, and Flutterwave test credentials for bank verification.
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
- `GET /v1/banks` — Bearer token; Nigerian bank names and provider bank codes fetched from Flutterwave
- `POST /v1/bank-accounts/resolve` — Bearer token, `{ accountNumber, bankCode }`; requires a 10-digit NUBAN and returns the Flutterwave-confirmed account name without storing the account
- `POST /v1/payments/paystack/initialize` — Bearer token, `{ amountKobo }`
- `POST /v1/payments/paystack/verify` — Bearer token, `{ reference }`
- `POST /v1/webhooks/paystack` — Paystack only, signature required

Amounts are integer kobo. Minimum funding amount is ₦100. API returns a checkout URL; the Android client should open it in a secure browser/custom tab and then ask the backend to verify the returned reference. Never credit based on the Android redirect alone.

## Deployment
Set `DATABASE_URL`, `JWT_SECRET`, Paystack test credentials for deposits, and `FLUTTERWAVE_SECRET_KEY` for bank verification as secret environment variables on the backend service. Keep secrets server-side only. Do not provision paid infrastructure without explicit approval.

## Bank account verification — Flutterwave only
- Both `GET /v1/banks` and `POST /v1/bank-accounts/resolve` use Flutterwave directly. Paystack is not called anywhere in the bank-list or account-resolution flow.
- The backend requires `FLUTTERWAVE_SECRET_KEY` to begin with `FLWSECK_TEST-`; live keys are deliberately refused in this integration.
- The bank list comes from Flutterwave's Nigerian bank directory. The exact Flutterwave bank code returned to the Android app is sent unchanged to Flutterwave account resolution; no cross-provider bank-code mapping is performed.
- Account resolution is rate-limited to 8 requests per minute per client. Provider outages, invalid responses, or account-number mismatches fail closed.
- Every new lookup performs a live provider lookup; no 24-hour verification cache is used. Account numbers are not logged, stored, or returned in the response. No beneficiary is created or saved.
- The response contains only the Flutterwave-confirmed account name, verification timestamp and provider identifier.
- This is an account-name lookup only. It does not create a transfer recipient, initiate a transfer, debit a wallet, or authorize a withdrawal.
- Paystack remains in place only for the existing test-mode deposit and reconciliation flows; this change does not alter those flows.
