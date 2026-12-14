import test from "node:test";
import assert from "node:assert/strict";
import { BILL_PAYMENT_CATEGORIES, billPaymentReadiness, buildBillersQuery, buildBillProductsQuery } from "./billPayments";

test("bill payment catalogue includes airtime, data, electricity, TV and education e-pins", () => {
  assert.deepEqual(BILL_PAYMENT_CATEGORIES.map(item => item.id), ["airtime", "data", "electricity", "tv", "education"]);
});

test("Monnify biller and product queries use Monnify API snake_case parameter names", () => {
  assert.equal(buildBillersQuery("ELECTRICITY", 0, 50), "page=0&size=50&category_code=ELECTRICITY");
  assert.equal(buildBillProductsQuery("IKEDC", 0, 50), "biller_code=IKEDC&page=0&size=50");
  assert.equal(buildBillersQuery(undefined, 2, 25), "page=2&size=25");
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


test("readiness identifies sandbox credential fallback without exposing credentials", () => {
  const readiness = billPaymentReadiness({
    MONNIFY_API_KEY: "MK_TEST_example",
    MONNIFY_SECRET_KEY: "secret-value",
    MONNIFY_BILLS_PAYMENT_ACTIVATED: "true"
  });
  assert.equal(readiness.credentialsSource, "standard_account");
  assert.match(String(readiness.configurationNotice), /Standard Monnify account credentials are configured/);
  assert.equal(JSON.stringify(readiness).includes("secret-value"), false);
});

test("readiness prefers dedicated Bills Payment credentials", () => {
  const readiness = billPaymentReadiness({
    MONNIFY_BILLS_ENV: "LIVE",
    MONNIFY_BILLS_API_KEY: "live-key-placeholder",
    MONNIFY_BILLS_SECRET_KEY: "live-secret-placeholder",
    MONNIFY_BILLS_PAYMENT_ACTIVATED: "true"
  });
  assert.equal(readiness.credentialsSource, "standard_account");
  assert.equal(readiness.configurationNotice, null);
});
