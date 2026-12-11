import test from "node:test";
import assert from "node:assert/strict";
import { reconciliationRetryDelaySeconds } from "./depositReconciliation";

test("reconciliation uses exponential backoff capped at one hour", () => {
  assert.deepEqual(
    [1, 2, 3, 4, 5, 6, 7, 8].map(reconciliationRetryDelaySeconds),
    [60, 120, 240, 480, 960, 1920, 3600, 3600]
  );
});

test("reconciliation rejects invalid retry attempt numbers", () => {
  for (const attempt of [0, -1, 1.5, Number.NaN]) {
    assert.throws(() => reconciliationRetryDelaySeconds(attempt), /positive integer/);
  }
});
