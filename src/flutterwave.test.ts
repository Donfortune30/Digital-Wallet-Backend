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


test("maps provider bank codes by an unambiguous normalized bank name", async () => {
  const { mapFlutterwaveBankCode } = await import("./flutterwave");
  assert.equal(mapFlutterwaveBankCode("Access Bank", [
    { code: "044", name: "Access Bank Plc" },
    { code: "058", name: "Guaranty Trust Bank" }
  ]), "044");
  assert.equal(mapFlutterwaveBankCode("Unknown Bank", [{ code: "999", name: "Another Bank" }]), null);
  assert.equal(mapFlutterwaveBankCode("Access Bank", [
    { code: "044", name: "Access Bank" },
    { code: "045", name: "Access Bank PLC" }
  ]), null);
});
