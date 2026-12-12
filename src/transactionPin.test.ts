import test from "node:test";
import assert from "node:assert/strict";
import { isValidTransactionPin, nextTransactionPinFailure } from "./transactionPin";

test("transaction PIN must contain exactly four digits", () => {
  assert.equal(isValidTransactionPin("1234"), true);
  assert.equal(isValidTransactionPin("123"), false);
  assert.equal(isValidTransactionPin("12347"), false);
  assert.equal(isValidTransactionPin("12a4"), false);
  assert.equal(isValidTransactionPin("１２３４"), false);
});

test("transaction PIN lockout starts on the fifth consecutive failure", () => {
  assert.deepEqual(nextTransactionPinFailure(0), { failedAttempts: 1, shouldLock: false });
  assert.deepEqual(nextTransactionPinFailure(3), { failedAttempts: 4, shouldLock: false });
  assert.deepEqual(nextTransactionPinFailure(4), { failedAttempts: 5, shouldLock: true });
  assert.deepEqual(nextTransactionPinFailure(5), { failedAttempts: 5, shouldLock: true });
});
