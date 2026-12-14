import test from "node:test";
import assert from "node:assert/strict";
import { getMonnifyBillsEnvironment, monnifyBillsGet, monnifyBillsPost, parseMonnifyBillRequery } from "./monnifyBills";

test("Monnify Bills Payment defaults to sandbox and accepts only explicit environments", () => {
  assert.equal(getMonnifyBillsEnvironment({}), "SANDBOX");
  assert.equal(getMonnifyBillsEnvironment({ MONNIFY_BILLS_ENV: "LIVE" }), "LIVE");
  assert.throws(() => getMonnifyBillsEnvironment({ MONNIFY_BILLS_ENV: "production" }), /MONNIFY_BILLS_ENV_INVALID/);
});

test("Bills Payment requires dedicated credentials and rejects environment mismatches", async () => {
  const oldKey = process.env.MONNIFY_BILLS_API_KEY;
  const oldSecret = process.env.MONNIFY_BILLS_SECRET_KEY;
  const oldEnvironment = process.env.MONNIFY_BILLS_ENV;
  const restore = (name: string, value: string | undefined) => { if (value === undefined) delete process.env[name]; else process.env[name] = value; };
  try {
    delete process.env.MONNIFY_BILLS_API_KEY;
    delete process.env.MONNIFY_BILLS_SECRET_KEY;
    delete process.env.MONNIFY_BILLS_ENV;
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_SANDBOX_BILLS_CREDENTIALS_NOT_CONFIGURED/);
    process.env.MONNIFY_BILLS_API_KEY = "MK_LIVE_like-key";
    process.env.MONNIFY_BILLS_SECRET_KEY = "configured";
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_SANDBOX_BILLS_CREDENTIALS_NOT_CONFIGURED/);
    process.env.MONNIFY_BILLS_ENV = "LIVE";
    process.env.MONNIFY_BILLS_API_KEY = "MK_TEST_not-a-live-key";
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_LIVE_BILLS_CREDENTIALS_NOT_CONFIGURED/);
  } finally {
    restore("MONNIFY_BILLS_API_KEY", oldKey);
    restore("MONNIFY_BILLS_SECRET_KEY", oldSecret);
    restore("MONNIFY_BILLS_ENV", oldEnvironment);
  }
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
