import test from "node:test";
import assert from "node:assert/strict";
import { monnifyBillsGet, monnifyBillsPost } from "./monnifyBills";

test("Monnify Bills Payment client refuses missing or live credentials", async () => {
  const oldKey = process.env.MONNIFY_API_KEY;
  const oldSecret = process.env.MONNIFY_SECRET_KEY;
  try {
    delete process.env.MONNIFY_API_KEY;
    delete process.env.MONNIFY_SECRET_KEY;
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_SANDBOX_CREDENTIALS_NOT_CONFIGURED/);
    process.env.MONNIFY_API_KEY = "MK_PROD_not-a-test-key";
    process.env.MONNIFY_SECRET_KEY = "configured";
    await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/biller-categories"), /MONNIFY_SANDBOX_CREDENTIALS_NOT_CONFIGURED/);
  } finally {
    if (oldKey === undefined) delete process.env.MONNIFY_API_KEY; else process.env.MONNIFY_API_KEY = oldKey;
    if (oldSecret === undefined) delete process.env.MONNIFY_SECRET_KEY; else process.env.MONNIFY_SECRET_KEY = oldSecret;
  }
});

test("Monnify Bills Payment client only allows read-only catalogue and customer validation routes", async () => {
  await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/vend"), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
  await assert.rejects(() => monnifyBillsGet("/v1/vas/bills-payment/../auth/login"), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
  await assert.rejects(() => monnifyBillsPost("/v1/vas/bills-payment/vend", {}), /MONNIFY_BILLS_ROUTE_NOT_ALLOWED/);
});
