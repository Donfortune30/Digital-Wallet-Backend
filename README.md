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
- Authenticated Nigerian bank list and instant account-name resolution with Paystack primary and optional Flutterwave test-mode fallback (lookup only; no transfers or beneficiary persistence)

This is an integration foundation, not a production-ready financial service. Withdrawals, bank account enquiry, transfers, airtime, data, bills, KYC, admin operations and customer support are not implemented yet. Deposit reconciliation runs automatically in bounded batches in Paystack test mode only. No live funds should be accepted.

## Local setup
1. Use Node.js 20 or newer and PostgreSQL.
2. Copy `.env.example` to `.env` and set a private database URL, a random JWT secret (32+ characters), Paystack test credentials, and (for fallback verification) Flutterwave test credentials.
3. Install dependencies with `npm install`.
4. Run `npm run db:migrate`.
5. Run `npm run dev`; health check: `GET /health`.

## Paystack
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
- `GET /v1/banks` — Bearer token; active Nigerian banks and bank codes from Paystack test mode
- `POST /v1/bank-accounts/resolve` — Bearer token, `{ accountNumber, bankCode }`; requires a 10-digit NUBAN and returns the provider-resolved account name without storing the account
- `POST /v1/payments/paystack/initialize` — Bearer token, `{ amountKobo }`
- `POST /v1/payments/paystack/verify` — Bearer token, `{ reference }`
- `POST /v1/webhooks/paystack` — Paystack only, signature required

Amounts are integer kobo. Minimum funding amount is ₦100. API returns a checkout URL; the Android client should open it in a secure browser/custom tab and then ask the backend to verify the returned reference. Never credit based on the Android redirect alone.

## Deployment
Render deployment and a managed PostgreSQL database are separate steps. Set `DATABASE_URL`, `JWT_SECRET`, `PAYSTACK_SECRET_KEY`, and `PAYSTACK_WEBHOOK_SECRET` as secret environment variables on the backend service. Set `CORS_ORIGINS` only if a browser client is used. Do not provision paid infrastructure without explicit approval.


## Bank account name lookup (test mode only)
- The primary provider requires `PAYSTACK_SECRET_KEY` to begin with `sk_test_`; live keys are refused.
- If Paystack returns HTTP 429 or its cooldown is active, the backend immediately uses Flutterwave only when `FLUTTERWAVE_SECRET_KEY` is configured with a test key beginning `FLWSECK_TEST-`. Live Flutterwave keys are refused by this fallback.
- `GET /v1/banks` returns active Nigerian bank names and provider bank codes. The list is cached privately for up to one hour by clients.
- `POST /v1/bank-accounts/resolve` accepts only a 10-digit account number and numeric bank code. It calls Paystack's `GET /bank/resolve` endpoint server-side, and on Paystack 429/cooldown can call Flutterwave's `POST /v3/accounts/resolve` endpoint server-side when the Flutterwave test key is configured. It returns only the provider-confirmed account name and verification timestamp.
- Account resolution is rate-limited to 8 requests per minute per client. Invalid provider responses and provider outages fail closed.
- Every new lookup performs a live provider lookup; no 24-hour verification cache is used. Account numbers are not logged, stored, or returned in the response. No beneficiary is created or saved.
- The fallback verifies that the returned account number exactly matches the requested account number before accepting the returned name. Provider credentials remain server-side in Render environment variables.
- This is an account-name lookup only. It does not create a transfer recipient, initiate a transfer, debit a wallet, or authorize a withdrawal. A future payout flow must perform a fresh server-side resolution immediately before any payout and require customer confirmation of the returned name.
- Paystack test credentials may not resolve real customer accounts; the Android app must clearly show that this is test-environment functionality.
