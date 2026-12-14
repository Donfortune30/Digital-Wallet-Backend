import test from "node:test";
import assert from "node:assert/strict";
import { getMonnifyBillsEnvironment, hasMonnifyBillsCredentials, monnifyBillsGet, monnifyBillsPost, parseMonnifyBillRequery } from "./monnifyBills";

test("Monnify Bills Payment defaults to sandbox and accepts only explicit environments", () => {
  assert.equal(getMonnifyBillsEnvironment({}), "SANDBOX");
  assert.equal(getMonnifyBillsEnvironment({ MONNIFY_BILLS_ENV: "LIVE" }), "LIVE");
  assert.throws(() => getMonnifyBillsEnvironment({ MONNIFY_BILLS_ENV: "production" }), /MONNIFY_BILLS_ENV_INVALID/);
});

test("sandbox can reuse the existing sandbox account credentials for read-only bills discovery", () => {
  assert.equal(hasMonnifyBillsCredentials({ MONNIFY_API_KEY: "MK_TEST_existing", MONNIFY_SECRET_KEY: "sandbox-secret" }), true);
  assert.equal(hasMonnifyBillsCredentials({ MONNIFY_API_KEY: "MK_PROD_like", MONNIFY_SECRET_KEY: "secret" }), false);
});

test("live bills payment never falls back to sandbox account-enquiry credentials", () => {
  assert.equal(hasMonnifyBillsCredentials({
    MONNIFY_BILLS_ENV: "LIVE",
    MONNIFY_API_KEY: "MK_TEST_existing",
    MONNIFY_SECRET_KEY: "sandbox-secret"
  }), false);
  assert.equal(hasMonnifyBillsCredentials({
    MONNIFY_BILLS_ENV: "LIVE",
    MONNIFY_BILLS_API_KEY: "MK_LIVE_key",
    MONNIFY_BILLS_SECRET_KEY: "live-secret"
  }), true);
});

test("partial dedicated credentials do not mix with account-enquiry credentials", () => {
  assert.equal(hasMonnifyBillsCredentials({
    MONNIFY_BILLS_API_KEY: "MK_TEST_dedicated",
    MONNIFY_API_KEY: "MK_TEST_existing",
    MONNIFY_SECRET_KEY: "sandbox-secret"
  }), false);
});

test("live mode requires both dedicated production key and secret", () => {
  assert.equal(hasMonnifyBillsCredentials({
    MONNIFY_BILLS_ENV: "LIVE",
    MONNIFY_BILLS_SECRET_KEY: "live-secret"
  }), false);
});

test("read-only catalogue client blocks vend, requery and path traversal", async () => {
  await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/vend"), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
  await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/requery"), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
  await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/../auth/login"), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
  await assert.rejects(() => monnifyBillsPost("/v1/vas/bills-payment/vend", {}), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
});

test("requery parser accepts only authoritative known statuses and matching references", () => {
  assert.equal(parseMonnifyBillRequery({ status: "IN_PROGRESS", reference: "MARK123456" }, "MARK123456"), "IN_PROGRESS");
  assert.equal(parseMonnifyBillRequery({ status: "SUCCESS" }, "MARK123456"), "SUCCESS");
  assert.equal(parseMonnifyBillRequery({ status: "FAILED" }, "MARK123456"), "FAILED");
  assert.throws(() => parseMonnifyBillRequery({ status: "SUCCESS", reference: "OTHER123" }, "MARK123456"), /REFERENCE_MISMATCH/);
  assert.throws(() => parseMonnifyBillRequery({ status: "UNKNOWN" }, "MARK123456"), /STATUS_UNKNOWN/);
});
