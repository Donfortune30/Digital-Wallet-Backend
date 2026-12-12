# MARKPAY bill-payments readiness

## Scope
The customer bill-payments area is planned for airtime/VTU, mobile data, electricity/token purchases, and TV subscriptions. Monnify is the intended primary aggregator.

## Current backend foundation
- Authenticated readiness endpoint: `GET /v1/bill-payments/readiness`.
- Authenticated category endpoint: `GET /v1/bill-payments/categories`.
- Categories are product navigation only; no biller, package, meter, smartcard, or customer validation result is fabricated.
- There is intentionally no quote, wallet debit, vend, or success endpoint in this phase.

## Activation and production gates
Monnify Bills Payment is separately enabled per merchant. Existing Monnify bank-account verification credentials do not prove Bills Payment activation. Set `MONNIFY_BILLS_PAYMENT_ACTIVATED=true` only after Monnify confirms activation in writing. This flag reports readiness only; it does not enable vending.

Live vending remains hard-disabled in this code until all of the following are completed:
1. Monnify confirms Bills Payment activation and supplies the applicable production documentation and credentials.
2. A licensed financial partner and approved custody/settlement model are in place.
3. Wallet debit, provider vend, idempotency, signed callback/requery, refund/reversal, reconciliation, and audit controls are implemented and tested end-to-end.
4. Product pricing, fees, limits, customer disclosures, and receipts are approved.

## Security requirements for the next implementation phase
- Never put Monnify secrets in Android or source control.
- Validate account/meter/smartcard details with the provider before showing a final confirmation.
- Require the server-side six-digit transaction PIN for every purchase.
- Enforce per-user idempotency and prevent duplicate wallet debits.
- Do not mark pending/unknown provider responses successful; reconcile by provider reference.
- Store immutable transaction events and issue table-format receipts only from authoritative backend records.
