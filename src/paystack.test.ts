import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { validWebhookSignature } from "./paystack";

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
