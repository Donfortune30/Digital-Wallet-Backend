import test from "node:test";
import assert from "node:assert/strict";
import { serializePaymentTransaction } from "./transactions";

test("serializes a successful deposit without exposing database identifiers", () => {
  const result = serializePaymentTransaction({
    reference: "dw_test_reference",
    amount_kobo: "250000",
    currency: "NGN",
    status: "success",
    created_at: new Date("2026-12-10T12:00:00.000Z")
  });
  assert.deepEqual(result, {
    reference: "dw_test_reference",
    title: "Paystack deposit",
    amountKobo: 250000,
    currency: "NGN",
    status: "successful",
    createdAt: "2026-12-10T12:00:00.000Z"
  });
  assert.equal("id" in result, false);
});

test("normalizes pending and initialization failure states", () => {
  const base = {
    reference: "dw_test_reference",
    amount_kobo: 10000,
    currency: "NGN",
    created_at: new Date("2026-12-10T12:00:00.000Z")
  };
  assert.equal(serializePaymentTransaction({ ...base, status: "pending" }).status, "pending");
  assert.equal(serializePaymentTransaction({ ...base, status: "initialization_failed" }).status, "failed");
});

test("rejects unsafe stored amounts", () => {
  assert.throws(() => serializePaymentTransaction({
    reference: "dw_test_reference",
    amount_kobo: Number.MAX_SAFE_INTEGER + 1,
    currency: "NGN",
    status: "success",
    created_at: new Date()
  }));
});
