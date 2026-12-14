import test from "node:test";
import assert from "node:assert/strict";
import { getMonnifyBillsEnvironment, monnifyBillsGet, monnifyBillsPost } from "./monnifyBills";

test("Monnify Bills Payment defaults to sandbox and accepts only explicit environments", () => {
  assert.equal(getMonnifyBillsEnvironment({}), "SANDBOX");
  assert.equal(getMonnifyBillsEnvironment({ MONNIFY_BILLS_ENV: "LIVE" }), "LIVE");
  assert.throws(() => getMonnifyBillsEnvironment({ MONNIFY_BILLS_ENV: "production" }), /MONNIFY_BILLS_ENV_INVALID/);
});

test("Monnify Bills Payment client refuses missing or environment-mismatched credentials", async () => {
  const oldKey = process.env.MONNIFY_API_KEY;
  const oldSecret = process.env.MONNIFY_SECRET_KEY;
  const oldEnvironment = process.env.MONNIFY_BILLS_ENV;
  try {
    delete process.env.MONNIFY_API_KEY;
    delete process.env.MONNIFY_SECRET_KEY;
    delete process.env.MONNIFY_BILLS_ENV;
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_SANDBOX_CREDENTIALS_NOT_CONFIGURED/);

    process.env.MONNIFY_API_KEY = "MK_PROD_not-a-test-key";
    process.env.MONNIFY_SECRET_KEY = "configured";
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_SANDBOX_CREDENTIALS_NOT_CONFIGURED/);

    process.env.MONNIFY_BILLS_ENV = "LIVE";
    process.env.MONNIFY_API_KEY = "MK_TEST_not-a-live-key";
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_LIVE_CREDENTIALS_NOT_CONFIGURED/);
  } finally {
    if (oldKey === undefined) delete process.env.MONNIFY_API_KEY; else process.env.MONNIFY_API_KEY = oldKey;
    if (oldSecret === undefined) delete process.env.MONNIFY_SECRET_KEY; else process.env.MONNIFY_SECRET_KEY = oldSecret;
    if (oldEnvironment === undefined) delete process.env.MONNIFY_BILLS_ENV; else process.env.MONNIFY_BILLS_ENV = oldEnvironment;
  }
});

test("Monnify Bills Payment client only allows read-only catalogue and customer validation routes", async () => {
  await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/vend"), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
  await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/../auth/login"), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
  await assert.rejects(() => monnifyBillsPost("/v1/vas/bills-payment/vend", {}), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
});
