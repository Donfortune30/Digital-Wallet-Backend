import test from "node:test";
import assert from "node:assert/strict";
import { isValidCustomerPassword } from "./customerSecurity";
import { sessionVersionMatches } from "./auth";

test("customer password policy requires 10+ characters, letters and numbers within bcrypt byte limit", () => {
  assert.equal(isValidCustomerPassword("walletsecure2026"), true);
  assert.equal(isValidCustomerPassword("short123"), false);
  assert.equal(isValidCustomerPassword("onlyletterssecure"), false);
  assert.equal(isValidCustomerPassword("123456789012"), false);
  assert.equal(isValidCustomerPassword("é".repeat(40) + "a1"), false);
});

test("session version check preserves legacy version zero and rejects revoked tokens", () => {
  assert.equal(sessionVersionMatches(undefined, 0), true);
  assert.equal(sessionVersionMatches(0, 0), true);
  assert.equal(sessionVersionMatches(0, 1), false);
  assert.equal(sessionVersionMatches(3, 3), true);
});
