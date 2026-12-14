import test from "node:test";
import assert from "node:assert/strict";
import { billPaymentReconciliationRetryDelaySeconds, mapMonnifyBillStatus } from "./billPaymentReconciliation";

test("Monnify bill requery statuses map only to known lifecycle states", () => {
  assert.equal(mapMonnifyBillStatus("IN_PROGRESS"), "pending");
  assert.equal(mapMonnifyBillStatus("SUCCESS"), "succeeded");
  assert.equal(mapMonnifyBillStatus("FAILED"), "failed");
});

test("bill-payment reconciliation uses bounded exponential backoff", () => {
  assert.equal(billPaymentReconciliationRetryDelaySeconds(1), 30);
  assert.equal(billPaymentReconciliationRetryDelaySeconds(2), 60);
  assert.equal(billPaymentReconciliationRetryDelaySeconds(3), 120);
  assert.equal(billPaymentReconciliationRetryDelaySeconds(20), 3600);
  assert.throws(() => billPaymentReconciliationRetryDelaySeconds(0), /positive integer/);
});
