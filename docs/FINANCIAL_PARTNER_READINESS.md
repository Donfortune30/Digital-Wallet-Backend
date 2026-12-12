# MARKPAY Financial Partner Readiness

## Status

**No custody partner has been selected. Production custody and real-money movement are not approved.**

This document is a due-diligence and engineering plan. It is not a legal opinion, CBN approval, licence confirmation, or permission to accept deposits.

## Regulatory starting point

The CBN's published Payment Service Providers register separates Mobile Money Operator (MMO) licences from Switching & Processing licences and other payment categories. Do not infer custody rights from a generic claim that a company is a payment provider. Verify the exact licensed legal entity, current licence category, permitted activities and contracted product against current CBN records and the applicable rules.

The CBN's 2021 Mobile Money Services framework identifies wallet creation and management and e-money issuance as MMO-permitted activities. It also sets out nominee/settlement-account requirements. A bank, Microfinance Bank, Payment Service Bank or MMO may be a potential partner depending on the exact legal and product structure; none is automatically approved for MARKPAY merely because of its category.

Official starting references:
- CBN Payment Service Providers register: https://www.cbn.gov.ng/PaymentsSystem/PSPs.html
- CBN Mobile Money Services Framework (July 2021): https://www.cbn.gov.ng/Out/2021/CCD/Framework%20and%20Guidelines%20on%20Mobile%20Money%20Services%20in%20Nigeria%20-%20July%202021.pdf
- CBN Payment Service Bank licensing guidelines: https://www.cbn.gov.ng/out/2018/fprd/guidelines%20for%20the%20licensing%20and%20regulation%20of%20payment%20services%20banks.pdf
- CBN BVN and identity guidance index: https://www.cbn.gov.ng/PaymentsSystem/BVN.html

Regulations and circulars can change. Obtain current Nigerian legal/compliance review before agreeing limits or launching.

## Partner due-diligence checklist

Before selecting a partner, obtain written answers and evidence for all of the following:

1. **Identity and licence**
   - Exact contracting and licensed legal entity name, registration details and current CBN licence category.
   - Current CBN register entry and permitted activities.
   - Whether the institution itself is the custodian or is acting through another named regulated institution.
2. **Custody product**
   - Exact product name and legal structure proposed for MARKPAY.
   - Whether customer funds are held in individual customer accounts, a safeguarded/nominee pool, or another approved structure.
   - Who legally owes the customer the balance, who controls the account, and how funds are segregated and reconciled.
   - Written confirmation that the proposed arrangement and product permit the intended wallet, transfers, withdrawals, bills and savings use cases.
3. **Customer protection**
   - Applicable safeguarding, insolvency, trust/nominee and set-off treatment.
   - NDIC coverage, if any, must be confirmed for the actual institution, account structure and customer; do not advertise blanket deposit insurance.
   - Complaints, refunds, failed transactions, reversals, fraud claims and dispute escalation.
4. **Operations and technology**
   - API documentation, sandbox access, authentication and signing requirements.
   - Idempotency, transaction status enquiry, webhook signing/retries and reconciliation files.
   - Settlement timing, fees, service levels, incident escalation and business continuity.
   - Security assessments, audit rights, data residency/retention and breach notification.
5. **KYC and compliance**
   - Which party performs customer due diligence, sanctions/PEP screening, transaction monitoring and regulatory reporting.
   - Approved BVN/NIN verification method, consent language, evidence returned and permitted data retention.
   - Tier eligibility, risk-based controls, limits and exception handling approved for this exact product.
6. **Commercial and legal**
   - Executed agreement, fee schedule, liability allocation, indemnities, termination/exit and customer migration arrangements.
   - Explicit permission to use the partner's product and APIs in the MARKPAY-branded customer journey.

## Identity verification design

The CBN's December 2023 direction on Tier 1 accounts/wallets requires BVN or NIN; higher tiers require both, with electronic validation by the regulated institution. Confirm the current wording and implementation with the selected institution and counsel before finalising the product's tier matrix.

MARKPAY must not treat a manually uploaded identity document as a substitute for required electronic BVN/NIN validation. Document uploads may remain supplementary evidence or support a partner-approved exception process.

Implementation principles:
- Identity checks run server-to-server through the selected partner or its explicitly approved verification provider.
- The app must never send BVN/NIN values to analytics, crash reporting, ordinary logs or unrelated services.
- Prefer provider-hosted/SDK capture or a short-lived provider session where supported.
- Persist only the minimum verification outcome, verification type, provider reference, timestamp and audit metadata needed for the approved purpose.
- Encrypt any legally required identity data, restrict access, define retention/deletion and record customer consent.
- Fail closed on provider timeouts, invalid signatures, mismatched customer references or inconclusive results.
- Tier requirements and numeric limits remain configuration/policy inputs; do not hard-code unapproved limits.

## Engineering boundary created in this milestone

- `src/financialPartner.ts` defines provider-neutral partner due-diligence and identity-verification contracts.
- Partner readiness is informational only. It never enables production transactions.
- No provider credentials, BVN/NIN capture, external verification calls, wallet custody, transfers, withdrawals, bill payments or savings funding are implemented by this scaffold.
- Existing Paystack test-mode deposits and Monnify sandbox account-name enquiry remain unchanged.
- Existing document-based manual KYC tier display remains unchanged until an approved migration plan is agreed.

## Activation gates

Production money movement remains disabled until all gates are independently completed:
1. Partner and exact custody product selected and verified.
2. Legal/compliance approval of the operating model, customer terms and tier matrix.
3. Partner API integration and sandbox certification.
4. Ledger, settlement, reconciliation, idempotency, reversals and dispute testing.
5. Security/privacy review and operational readiness.
6. Explicit product-owner approval for a separately scoped production-release milestone.

A completed checklist or passing automated test is not itself authorisation to launch.
