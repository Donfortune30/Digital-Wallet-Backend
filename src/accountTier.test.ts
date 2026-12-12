import test from "node:test";
import assert from "node:assert/strict";
import { deriveAccountTier } from "./accountTier";

test("account tier remains Tier 1 until an identity document is approved", () => {
  assert.equal(deriveAccountTier([]), 1);
  assert.equal(deriveAccountTier(["national_id"]), 2);
  assert.equal(deriveAccountTier(["passport"]), 2);
});

test("Tier 3 requires both approved identity and proof of address", () => {
  assert.equal(deriveAccountTier(["proof_of_address"]), 1);
  assert.equal(deriveAccountTier(["national_id", "proof_of_address"]), 3);
  assert.equal(deriveAccountTier(["voters_card", "proof_of_address"]), 3);
  assert.equal(deriveAccountTier(["national_id", "proof_of_address", "passport"]), 3);
});
