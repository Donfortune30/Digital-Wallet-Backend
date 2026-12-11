import test from "node:test";
import assert from "node:assert/strict";
import { parseFlutterwaveResolution } from "./flutterwave";

test("accepts Flutterwave test response only for the exact requested account", () => {
  assert.deepEqual(parseFlutterwaveResolution(true, {
    status: "success",
    data: { account_number: "0123456789", account_name: "TEST CUSTOMER" }
  }, "0123456789"), { accountName: "TEST CUSTOMER" });
});

test("rejects mismatched account number and missing account name", () => {
  assert.throws(() => parseFlutterwaveResolution(true, {
    status: "success",
    data: { account_number: "9999999999", account_name: "TEST CUSTOMER" }
  }, "0123456789"));
  assert.throws(() => parseFlutterwaveResolution(true, {
    status: "success",
    data: { account_number: "0123456789" }
  }, "0123456789"));
});

test("classifies Flutterwave provider errors without exposing provider payloads", () => {
  assert.throws(() => parseFlutterwaveResolution(false, { status: "failed" }, "0123456789", 429),
    (error: unknown) => error instanceof Error && error.message === "FLUTTERWAVE_RESOLUTION_FAILED");
});
