import test from "node:test";
import assert from "node:assert/strict";
import { parseBankResolutionInput } from "./bankAccounts";

test("accepts a ten-digit Nigerian account number and numeric bank code", () => {
  assert.deepEqual(parseBankResolutionInput({ accountNumber: "0123456789", bankCode: "058" }), {
    success: true,
    data: { accountNumber: "0123456789", bankCode: "058" }
  });
});

test("rejects malformed account numbers and bank codes", () => {
  for (const value of [
    { accountNumber: "123456789", bankCode: "058" },
    { accountNumber: "12345678901", bankCode: "058" },
    { accountNumber: "12345A7890", bankCode: "058" },
    { accountNumber: "0123456789", bankCode: "" },
    { accountNumber: "0123456789", bankCode: "ABC" },
    { accountNumber: "0123456789", bankCode: "058", extra: "unexpected" }
  ]) assert.deepEqual(parseBankResolutionInput(value), { success: false });
});

test("rejects null and non-object request bodies", () => {
  assert.deepEqual(parseBankResolutionInput(null), { success: false });
  assert.deepEqual(parseBankResolutionInput("0123456789"), { success: false });
});
