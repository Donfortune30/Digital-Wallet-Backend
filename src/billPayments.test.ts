import test from "node:test";
import assert from "node:assert/strict";
import { BILL_PAYMENT_CATEGORIES, billPaymentReadiness } from "./billPayments";

test("bill payment catalogue contains all four requested service groups", () => {
  assert.deepEqual(BILL_PAYMENT_CATEGORIES.map(item => item.id), ["airtime", "data", "electricity", "tv"]);
});

test("readiness uses dedicated Bills Payment credentials and never enables live vending", () => {
  const readiness = billPaymentReadiness({
    MONNIFY_BILLS_API_KEY: "MK_TEST_example",
    MONNIFY_BILLS_SECRET_KEY: "test-secret",
    MONNIFY_BILLS_PAYMENT_ACTIVATED: "true"
  });
  assert.equal(readiness.providerCredentialsPresent, true);
  assert.equal(readiness.providerActivationConfirmed, true);
  assert.equal(readiness.financialPartnerApproved, false);
  assert.equal(readiness.liveVendingEnabled, false);
  assert.deepEqual(readiness.blockers, ["licensed_financial_partner_approval", "end_to_end_provider_and_ledger_certification"]);
  assert.match(readiness.nextStep, /Verify the dedicated Bills Payment credentials/);
});

test("account-name enquiry credentials do not count as Bills Payment credentials", () => {
  const readiness = billPaymentReadiness({ MONNIFY_API_KEY: "MK_TEST_example", MONNIFY_SECRET_KEY: "test-secret" });
  assert.equal(readiness.providerCredentialsPresent, false);
  assert.equal(readiness.providerActivationConfirmed, false);
  assert.equal(readiness.liveVendingEnabled, false);
});

test("readiness reports activation and missing credentials without exposing secrets", () => {
  const readiness = billPaymentReadiness({ MONNIFY_BILLS_PAYMENT_ACTIVATED: "true" });
  assert.equal(readiness.providerCredentialsPresent, false);
  assert.equal(readiness.providerActivationConfirmed, true);
  assert.equal(JSON.stringify(readiness).includes("test-secret"), false);
});
