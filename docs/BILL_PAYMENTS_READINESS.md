# MARKPAY bill-payments readiness

## Scope
The customer bill-payments area is planned for airtime/VTU, mobile data, electricity/token purchases, and TV subscriptions. Monnify is the intended primary aggregator; BuyPower may be evaluated as a backup.

## Provider API verification
The Monnify-maintained Node.js SDK confirms the API sequence and paths:
- GET `/api/v1/vas/bills-payment/biller-categories`
- GET `/api/v1/vas/bills-payment/billers`
- GET `/api/v1/vas/bills-payment/biller-products`
- POST `/api/v1/vas/bills-payment/validate-customer`
- POST `/api/v1/vas/bills-payment/vend`
- GET `/api/v1/vas/bills-payment/requery?reference=...`

The current backend supports read-only catalogue discovery and customer validation. It deliberately does not expose vend or requery yet. Provider API paths and request semantics are checked against the Monnify-maintained SDK, not guessed.

## Environment configuration
- `MONNIFY_BILLS_ENV=SANDBOX` (default) uses `https://sandbox.monnify.com/api` and requires an `MK_TEST_` API key.
- `MONNIFY_BILLS_ENV=LIVE` uses `https://api.monnify.com/api` and requires a non-sandbox API key (the client rejects `MK_TEST_` keys in Live mode).
- Both environments use `MONNIFY_API_KEY` and `MONNIFY_SECRET_KEY`; credentials must remain in Render environment variables and must never be committed or placed in Android.
- Switching the read-only API environment does not activate bill vending or move customer funds.

## Activation and production gates
Monnify confirmed by email that Bills Payment is enabled on the merchant account. That confirmation is recorded as provider activation, but live API credentials and a successful live authentication/catalogue check have not yet been verified. Existing Monnify account-name verification credentials do not prove Bills Payment credentials are configured.

Live vending remains disabled until:
1. Live API credentials are configured and live authentication, catalogue and customer validation are verified.
2. A licensed financial partner and approved custody/settlement model are confirmed.
3. Wallet debit, provider vend, per-customer idempotency, signed callback/requery, refund/reversal, reconciliation and audit controls are implemented and tested end-to-end.
4. Product pricing, fees, limits, customer disclosures and table-format receipts are approved.

## Security and transaction requirements
- Never put Monnify secrets in Android or source control.
- Validate meter/smartcard/phone details before showing a final confirmation.
- Require the server-side four-digit transaction PIN for every purchase.
- Enforce per-user idempotency and prevent duplicate wallet debits.
- Do not mark pending/unknown provider responses successful; reconcile by provider reference without initiating a second vend.
- Store immutable transaction events and issue receipts only from authoritative backend records.
