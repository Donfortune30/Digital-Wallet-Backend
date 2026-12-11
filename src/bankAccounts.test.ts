import test from "node:test";
import assert from "node:assert/strict";
import { parseBankResolutionInput } from "./bankAccounts";

test("accepts a ten-digit Nigerian account number and Flutterwave bank code", () => {
  assert.deepEqual(parseBankResolutionInput({ accountNumber: "0123456789", bankCode: "044" }), {
    success: true,
    data: { accountNumber: "0123456789", bankCode: "044" }
  });
});

test("rejects malformed account numbers, bank codes and unexpected fields", () => {
  for (const value of [
    { accountNumber: "123456789", bankCode: "044" },
    { accountNumber: "12345678901", bankCode: "044" },
    { accountNumber: "12345A7890", bankCode: "044" },
    { accountNumber: "0123456789", bankCode: "" },
    { accountNumber: "0123456789", bankCode: "ABC" },
    { accountNumber: "0123456789", bankCode: "012345678901" },
    { accountNumber: "0123456789", bankCode: "044", extra: "unexpected" }
  ]) assert.deepEqual(parseBankResolutionInput(value), { success: false });
});

test("rejects null and non-object request bodies", () => {
  assert.deepEqual(parseBankResolutionInput(null), { success: false });
  assert.deepEqual(parseBankResolutionInput("0123456789"), { success: false });
});
