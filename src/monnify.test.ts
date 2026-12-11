import test from "node:test";
import assert from "node:assert/strict";
import { parseMonnifyBanks, parseMonnifyResolution } from "./monnify";

test("parses Monnify Nigerian bank directory while preserving string bank codes", () => {
  assert.deepEqual(parseMonnifyBanks({
    requestSuccessful: true,
    responseCode: "0",
    responseBody: [
      { code: "044", name: "Access Bank" },
      { code: 58, name: "GTBank" },
      { code: "bad", name: "Invalid Bank" },
      { code: "099", name: " " }
    ]
  }), [
    { code: "044", name: "Access Bank" },
    { code: "58", name: "GTBank" }
  ]);
});

test("rejects unsuccessful or malformed Monnify bank directory responses", () => {
  assert.throws(() => parseMonnifyBanks({ requestSuccessful: false, responseCode: "1", responseBody: [] }));
  assert.throws(() => parseMonnifyBanks({ requestSuccessful: true, responseCode: "0" }));
});

test("accepts only a matching Monnify account number, bank code and account name", () => {
  assert.deepEqual(parseMonnifyResolution({
    requestSuccessful: true,
    responseCode: "0",
    responseBody: { accountNumber: "0123456789", bankCode: "044", accountName: "TEST CUSTOMER" }
  }, "0123456789", "044"), { accountName: "TEST CUSTOMER" });
});

test("rejects mismatched account number or bank code and missing account name", () => {
  const valid = { requestSuccessful: true, responseCode: "0" };
  assert.throws(() => parseMonnifyResolution({
    ...valid, responseBody: { accountNumber: "9999999999", bankCode: "044", accountName: "TEST CUSTOMER" }
  }, "0123456789", "044"));
  assert.throws(() => parseMonnifyResolution({
    ...valid, responseBody: { accountNumber: "0123456789", bankCode: "058", accountName: "TEST CUSTOMER" }
  }, "0123456789", "044"));
  assert.throws(() => parseMonnifyResolution({
    ...valid, responseBody: { accountNumber: "0123456789", bankCode: "044", accountName: " " }
  }, "0123456789", "044"));
});
