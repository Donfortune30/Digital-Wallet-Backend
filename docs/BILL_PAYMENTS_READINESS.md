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

The backend supports read-only catalogue discovery, customer validation and requery of existing provider references. It does not expose a vend endpoint. Provider API paths and request semantics are checked against the Monnify-maintained SDK.

## Environment configuration
- `MONNIFY_BILLS_ENV=SANDBOX` (default) uses `https://sandbox.monnify.com/api` and requires an `MK_TEST_` key.
- In SANDBOX only, the existing `MONNIFY_API_KEY` / `MONNIFY_SECRET_KEY` account-enquiry pair may be reused for catalogue and validation testing when no Bills Payment-specific pair is configured. These are test credentials and cannot be used in LIVE mode.
- `MONNIFY_BILLS_ENV=LIVE` uses `https://api.monnify.com/api` and requires a non-sandbox key in the dedicated `MONNIFY_BILLS_API_KEY` and `MONNIFY_BILLS_SECRET_KEY` variables. There is no fallback to account-enquiry credentials in LIVE mode.
- Keep all credentials in Render environment variables; never commit them or place them in Android.
- Selecting LIVE for read-only discovery does not activate bill vending or move customer funds.

## Activation and production gates
Monnify confirmed by email that Bills Payment is enabled on the merchant account. This confirms product activation at account level, not that dedicated live Bills Payment API credentials have been configured or tested. Live authentication, catalogue and customer validation remain to be verified.

Live vending remains disabled until:
1. Dedicated live Bills Payment credentials are configured and live authentication, catalogue and customer validation are verified.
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


## Scheduled status reconciliation
The backend runs a single-instance PostgreSQL-advisory-locked worker for submitted/pending bill transactions that already have a merchant vend reference. It calls Monnify requery only; it never sends a second vend request or debits a wallet. Status checks use bounded exponential backoff and append immutable transaction events. After eight status checks, records that remain pending or exhaust provider-error retries are marked for manual review; they are never silently marked successful.
