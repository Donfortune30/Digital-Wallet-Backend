import test from "node:test";
import assert from "node:assert/strict";
import { serializePaymentTransaction, parsePaymentTransactionHistoryQuery } from "./transactions";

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


test("parses paginated transaction history with safe defaults", () => {
  const parsed = parsePaymentTransactionHistoryQuery({});
  assert.equal(parsed.success, true);
  if (parsed.success) assert.deepEqual(parsed.data, { limit: 50, offset: 0 });
});

test("accepts a valid transaction history page", () => {
  const parsed = parsePaymentTransactionHistoryQuery({ limit: "25", offset: "75" });
  assert.equal(parsed.success, true);
  if (parsed.success) assert.deepEqual(parsed.data, { limit: 25, offset: 75 });
});

test("rejects invalid transaction history pagination", () => {
  for (const query of [
    { limit: "0", offset: "0" },
    { limit: "101", offset: "0" },
    { limit: "10.5", offset: "0" },
    { limit: "10", offset: "-1" },
    { limit: "10", offset: "10001" }
  ]) assert.equal(parsePaymentTransactionHistoryQuery(query).success, false);
});
