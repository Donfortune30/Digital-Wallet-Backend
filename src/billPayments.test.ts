import test from "node:test";
import assert from "node:assert/strict";
import { BILL_PAYMENT_CATEGORIES, billPaymentReadiness } from "./billPayments";

test("bill payment catalogue contains all four requested service groups", () => {
  assert.deepEqual(BILL_PAYMENT_CATEGORIES.map(item => item.id), ["airtime", "data", "electricity", "tv"]);
});

test("bill payment live vending remains disabled even when credentials and activation are present", () => {
  const readiness = billPaymentReadiness({
    MONNIFY_API_KEY: "MK_TEST_example",
    MONNIFY_SECRET_KEY: "test-secret",
    MONNIFY_BILLS_PAYMENT_ACTIVATED: "true"
  });
  assert.equal(readiness.providerActivationConfirmed, true);
  assert.equal(readiness.financialPartnerApproved, false);
  assert.equal(readiness.liveVendingEnabled, false);
  assert.equal(readiness.catalogueAvailable, false);
  assert.deepEqual(readiness.blockers, [
    "licensed_financial_partner_approval",
    "end_to_end_provider_and_ledger_certification"
  ]);
  assert.match(readiness.nextStep, /Test the sandbox catalogue and customer validation; live vending remains disabled/);
  assert.equal(readiness.status, "preparation");
});

test("credentials alone do not imply Bills Payment activation", () => {
  const readiness = billPaymentReadiness({
    MONNIFY_API_KEY: "MK_TEST_example",
    MONNIFY_SECRET_KEY: "test-secret"
  });
  assert.equal(readiness.providerCredentialsPresent, true);
  assert.equal(readiness.providerActivationConfirmed, false);
  assert.equal(readiness.liveVendingEnabled, false);
  assert.ok(readiness.blockers.includes("monnify_bills_activation_confirmation"));
  assert.match(readiness.nextStep, /Monnify activation was confirmed by email; verify sandbox credentials/);
});

test("missing credentials and activation are reported without exposing secret values", () => {
  const readiness = billPaymentReadiness({});
  assert.equal(readiness.providerCredentialsPresent, false);
  assert.equal(readiness.providerActivationConfirmed, false);
  assert.equal(JSON.stringify(readiness).includes("test-secret"), false);
});
