import test from "node:test";
import assert from "node:assert/strict";
import { isValidCustomerPassword } from "./customerSecurity";
import { sessionVersionMatches, signToken } from "./auth";
import jwt from "jsonwebtoken";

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

test("device session tokens contain a unique revocable session identifier", () => {
  process.env.JWT_SECRET = "device-session-test-secret-at-least-32-characters";
  const first = signToken("customer-1", 2);
  const second = signToken("customer-1", 2);
  const firstPayload = jwt.decode(first) as jwt.JwtPayload;
  const secondPayload = jwt.decode(second) as jwt.JwtPayload;
  assert.equal(firstPayload.sub, "customer-1");
  assert.equal(firstPayload.ver, 2);
  assert.equal(typeof firstPayload.jti, "string");
  assert.notEqual(firstPayload.jti, secondPayload.jti);
});
