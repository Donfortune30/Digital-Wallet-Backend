import test from "node:test";
import assert from "node:assert/strict";
import { isValidTransactionPin, nextTransactionPinFailure } from "./transactionPin";

test("transaction PIN must contain exactly six digits", () => {
  assert.equal(isValidTransactionPin("123456"), true);
  assert.equal(isValidTransactionPin("12345"), false);
  assert.equal(isValidTransactionPin("1234567"), false);
  assert.equal(isValidTransactionPin("12a456"), false);
  assert.equal(isValidTransactionPin("１２３４５６"), false);
});

test("transaction PIN lockout starts on the fifth consecutive failure", () => {
  assert.deepEqual(nextTransactionPinFailure(0), { failedAttempts: 1, shouldLock: false });
  assert.deepEqual(nextTransactionPinFailure(3), { failedAttempts: 4, shouldLock: false });
  assert.deepEqual(nextTransactionPinFailure(4), { failedAttempts: 5, shouldLock: true });
  assert.deepEqual(nextTransactionPinFailure(5), { failedAttempts: 5, shouldLock: true });
});
