import test from "node:test";
import assert from "node:assert/strict";
import {
  assertBillPaymentTransition,
  billPaymentNextState,
  canTransitionBillPayment,
  fingerprintCustomerReference
} from "./billPaymentLifecycle";

test("allows the provider lifecycle without treating pending as success", () => {
  assert.equal(billPaymentNextState("created", "failure"), "failed");
  assert.equal(billPaymentNextState("validated", "accepted"), "submitted");
  assert.equal(billPaymentNextState("submitted", "in_progress"), "pending");
  assert.equal(billPaymentNextState("pending", "success"), "succeeded");
});

test("allows terminal reversal only as an explicit compensating transition", () => {
  assert.equal(canTransitionBillPayment("succeeded", "reversed"), true);
  assert.equal(canTransitionBillPayment("failed", "reversed"), true);
  assert.equal(canTransitionBillPayment("reversed", "succeeded"), false);
});

test("rejects unsafe skips, duplicate submits and re-vending after pending", () => {
  assert.throws(() => assertBillPaymentTransition("created", "succeeded"), /INVALID_STATE_TRANSITION/);
  assert.throws(() => assertBillPaymentTransition("pending", "submitted"), /INVALID_STATE_TRANSITION/);
  assert.throws(() => assertBillPaymentTransition("succeeded", "submitted"), /INVALID_STATE_TRANSITION/);
});

test("fingerprints customer identifiers without retaining their cleartext", () => {
  const hash = fingerprintCustomerReference("  0123456789  ");
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.notEqual(hash, "0123456789");
  assert.throws(() => fingerprintCustomerReference("  "), /INVALID/);
});
