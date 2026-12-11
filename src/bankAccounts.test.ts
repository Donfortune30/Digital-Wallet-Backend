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

import { parsePaystackResolution, BankResolutionFailure } from "./bankAccounts";

test("accepts a successful provider response for the exact requested account", () => {
  assert.deepEqual(parsePaystackResolution(true, { status: true, data: { account_number: "0123456789", account_name: "TEST CUSTOMER" } }, "0123456789"), { accountName: "TEST CUSTOMER" });
});

test("classifies provider HTTP errors and retains only the numeric HTTP status", () => {
  assert.throws(
    () => parsePaystackResolution(false, { status: false }, "0123456789", 401),
    (error: unknown) => error instanceof BankResolutionFailure && error.reason === "provider_http_error" && error.httpStatus === 401
  );
});

test("rejects missing or mismatched returned account numbers", () => {
  assert.throws(() => parsePaystackResolution(true, { status: true, data: { account_name: "TEST" } }, "0123456789"), (error: unknown) => error instanceof BankResolutionFailure && error.reason === "provider_account_number_missing");
  assert.throws(() => parsePaystackResolution(true, { status: true, data: { account_number: "9999999999", account_name: "TEST" } }, "0123456789"), (error: unknown) => error instanceof BankResolutionFailure && error.reason === "provider_account_number_mismatch");
});

test("rejects provider responses without a confirmed account name", () => {
  assert.throws(() => parsePaystackResolution(true, { status: true, data: { account_number: "0123456789" } }, "0123456789"), (error: unknown) => error instanceof BankResolutionFailure && error.reason === "provider_account_name_missing");
});

test("classifies Paystack 429 responses and preserves a bounded retry delay", () => {
  assert.throws(
    () => parsePaystackResolution(false, { status: false }, "0123456789", 429, 45),
    (error: unknown) => error instanceof BankResolutionFailure &&
      error.reason === "provider_rate_limited" &&
      error.httpStatus === 429 &&
      error.retryAfterSeconds === 45
  );
});
