import test from "node:test";
import assert from "node:assert/strict";
import { sanitizePublicSupport } from "./publicSupport";

test("exposes only validated public support contact fields", () => {
  assert.deepEqual(sanitizePublicSupport({
    email: " help@markpay.example ",
    phone: "+234 800 000 0000",
    address: "Lagos, Nigeria",
    internalToken: "must-not-leak"
  }), {
    email: "help@markpay.example",
    phone: "+234 800 000 0000",
    address: "Lagos, Nigeria"
  });
});

test("returns empty contact fields for missing or malformed settings", () => {
  const empty = { email: "", phone: "", address: "" };
  assert.deepEqual(sanitizePublicSupport(null), empty);
  assert.deepEqual(sanitizePublicSupport("not-an-object"), empty);
  assert.deepEqual(sanitizePublicSupport({
    email: "not-an-email",
    phone: 123,
    address: ["private"]
  }), empty);
});

test("bounds public contact fields", () => {
  const result = sanitizePublicSupport({
    email: "x".repeat(260) + "@example.com",
    phone: "1".repeat(60),
    address: "a".repeat(400)
  });
  assert.equal(result.email, "");
  assert.equal(result.phone.length, 40);
  assert.equal(result.address.length, 300);
});
