import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { validWebhookSignature, validateVerifiedPayment } from "./paystack";

test("accepts only a matching, valid NGN test-mode verification", () => {
  const payment = { status: "success", reference: "dw_abc123", amount: 25000, currency: "NGN", domain: "test" };
  assert.equal(validateVerifiedPayment("dw_abc123", payment), payment);
});

test("rejects a provider response for a different payment reference", () => {
  assert.throws(() => validateVerifiedPayment("dw_expected", {
    status: "success", reference: "dw_other", amount: 25000, currency: "NGN", domain: "test"
  }), /reference mismatch/);
});

test("rejects live-domain, non-NGN, unsafe and non-positive payment values", () => {
  const base = { status: "success", reference: "dw_expected", amount: 25000, currency: "NGN", domain: "test" };
  assert.throws(() => validateVerifiedPayment("dw_expected", { ...base, domain: "live" }), /test environment/);
  assert.throws(() => validateVerifiedPayment("dw_expected", { ...base, currency: "USD" }), /invalid payment details/);
  assert.throws(() => validateVerifiedPayment("dw_expected", { ...base, amount: Number.MAX_SAFE_INTEGER + 1 }), /invalid payment details/);
  assert.throws(() => validateVerifiedPayment("dw_expected", { ...base, amount: 0 }), /invalid payment details/);
});

test("accepts valid legacy Paystack signature over raw bytes", () => {
  const body = Buffer.from('{"event":"ping","data":{}}');
  process.env.PAYSTACK_SECRET_KEY = "sk_test_unit_test_secret";
  const signature = crypto.createHmac("sha512", process.env.PAYSTACK_SECRET_KEY).update(body).digest("hex");
  assert.equal(validWebhookSignature(body, signature), true);
  assert.equal(validWebhookSignature(body, "0".repeat(128)), false);
});

test("rejects missing webhook signature", () => {
  assert.equal(validWebhookSignature(Buffer.from("{}"), undefined), false);
});

test("accepts valid timestamped webhook signing-secret signature", () => {
  const body = Buffer.from('{"event":"ping","data":{}}');
  const timestamp = Math.floor(Date.now() / 1000).toString();
  process.env.PAYSTACK_WEBHOOK_SECRET = "whsec_unit_test_secret";
  const signature = crypto.createHmac("sha512", process.env.PAYSTACK_WEBHOOK_SECRET)
    .update(timestamp + ".").update(body).digest("hex");
  assert.equal(validWebhookSignature(body, `t=${timestamp},v1=whk_test:${signature}`), true);
});

test("rejects stale timestamped webhook signature", () => {
  const body = Buffer.from("{}");
  process.env.PAYSTACK_WEBHOOK_SECRET = "whsec_unit_test_secret";
  const timestamp = (Math.floor(Date.now() / 1000) - 600).toString();
  const signature = crypto.createHmac("sha512", process.env.PAYSTACK_WEBHOOK_SECRET)
    .update(timestamp + ".").update(body).digest("hex");
  assert.equal(validWebhookSignature(body, `t=${timestamp},v1=whk_test:${signature}`), false);
});
