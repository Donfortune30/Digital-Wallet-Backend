import test from "node:test";
import assert from "node:assert/strict";
import { BILL_PAYMENT_CATEGORIES, billPaymentReadiness } from "./billPayments";

test("bill payment catalogue contains all four requested service groups", () => {
  assert.deepEqual(BILL_PAYMENT_CATEGORIES.map(item => item.id), ["airtime", "data", "electricity", "tv"]);
});

test("readiness uses existing sandbox credentials only in sandbox mode", () => {
  const readiness = billPaymentReadiness({
    MONNIFY_API_KEY: "MK_TEST_example",
    MONNIFY_SECRET_KEY: "test-secret",
    MONNIFY_BILLS_PAYMENT_ACTIVATED: "true"
  });
  assert.equal(readiness.providerCredentialsPresent, true);
  assert.equal(readiness.environment, "SANDBOX");
  assert.equal(readiness.providerActivationConfirmed, true);
  assert.equal(readiness.financialPartnerApproved, false);
  assert.equal(readiness.liveVendingEnabled, false);
});

test("sandbox credentials never satisfy live readiness", () => {
  const readiness = billPaymentReadiness({
    MONNIFY_BILLS_ENV: "LIVE",
    MONNIFY_API_KEY: "MK_TEST_example",
    MONNIFY_SECRET_KEY: "test-secret",
    MONNIFY_BILLS_PAYMENT_ACTIVATED: "true"
  });
  assert.equal(readiness.providerCredentialsPresent, false);
  assert.equal(readiness.environment, "LIVE");
  assert.equal(readiness.liveVendingEnabled, false);
});

test("dedicated bills credentials take precedence and missing credentials remain hidden", () => {
  const readiness = billPaymentReadiness({ MONNIFY_BILLS_PAYMENT_ACTIVATED: "true" });
  assert.equal(readiness.providerCredentialsPresent, false);
  assert.equal(readiness.providerActivationConfirmed, true);
  assert.equal(JSON.stringify(readiness).includes("test-secret"), false);
});
