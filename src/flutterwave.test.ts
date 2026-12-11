import test from "node:test";
import assert from "node:assert/strict";
import { parseFlutterwaveBanks, parseFlutterwaveResolution } from "./flutterwave";

test("accepts Flutterwave Nigerian bank directory and preserves provider bank codes", () => {
  assert.deepEqual(parseFlutterwaveBanks(true, {
    status: "success",
    data: [
      { code: "044", name: "Access Bank Plc" },
      { code: 58, name: "Guaranty Trust Bank" },
      { code: "bad-code", name: "Invalid Bank" },
      { code: "099", name: "  " }
    ]
  }), [
    { code: "044", name: "Access Bank Plc" },
    { code: "58", name: "Guaranty Trust Bank" }
  ]);
});

test("rejects an unavailable or malformed Flutterwave bank directory", () => {
  assert.throws(() => parseFlutterwaveBanks(false, { status: "success", data: [] }));
  assert.throws(() => parseFlutterwaveBanks(true, { status: "error", data: [] }));
});

test("accepts Flutterwave resolution only for the exact requested account", () => {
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

test("rejects provider errors without exposing provider payloads", () => {
  assert.throws(() => parseFlutterwaveResolution(false, { status: "failed" }, "0123456789"),
    (error: unknown) => error instanceof Error && error.message === "FLUTTERWAVE_RESOLUTION_FAILED");
});
