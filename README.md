# Digital Wallet Backend

Private API for the Digital Wallet Android client. This repository contains server code only; never copy secrets or production signing material into source control.

## Current scope
- Health endpoint
- Server-side registration/login with bcrypt password hashes and signed 12-hour JWT sessions
- Authenticated NGN wallet balance endpoint
- Paystack **test-mode** deposit initialization and server-side verification
- Signed webhook validation and idempotent wallet crediting
- PostgreSQL schema/migration

This is an integration foundation, not a production-ready financial service. Withdrawals, bank account enquiry, transfers, airtime, data, bills, KYC, admin operations, reconciliation and customer support are not implemented yet. No live funds should be accepted.

## Local setup
1. Use Node.js 20 or newer and PostgreSQL.
2. Copy `.env.example` to `.env` and set a private database URL, a random JWT secret (32+ characters), and Paystack test credentials.
3. Install dependencies with `npm install`.
4. Run `npm run db:migrate`.
5. Run `npm run dev`; health check: `GET /health`.

## Paystack
- Use only test credentials while developing: `sk_test_...` and test webhook signing secret `whsec_...`.
- Keep both values in the hosting provider's secret environment settings, never in Android code, GitHub, logs, or chat.
- Configure the Paystack test webhook URL as `https://YOUR_API_HOST/v1/webhooks/paystack`.
- The server verifies the webhook signature on the original raw body and independently calls Paystack's verify endpoint before crediting.
- The expected amount and currency must match the server-side pending payment record. Duplicate webhook/verify deliveries cannot credit twice.
- The current code deliberately refuses live `sk_live_` keys.

## API
- `GET /health`
- `POST /v1/auth/register` — `{ fullName, email, phone, password }`
- `POST /v1/auth/login` — `{ identifier, password }`
- `GET /v1/wallet` — Bearer token
- `POST /v1/payments/paystack/initialize` — Bearer token, `{ amountKobo }`
- `POST /v1/payments/paystack/verify` — Bearer token, `{ reference }`
- `POST /v1/webhooks/paystack` — Paystack only, signature required

Amounts are integer kobo. Minimum funding amount is ₦100. API returns a checkout URL; the Android client should open it in a secure browser/custom tab and then ask the backend to verify the returned reference. Never credit based on the Android redirect alone.

## Deployment
Render deployment and a managed PostgreSQL database are separate steps. Set `DATABASE_URL`, `JWT_SECRET`, `PAYSTACK_SECRET_KEY`, and `PAYSTACK_WEBHOOK_SECRET` as secret environment variables on the backend service. Set `CORS_ORIGINS` only if a browser client is used. Do not provision paid infrastructure without explicit approval.
