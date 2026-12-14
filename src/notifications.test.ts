import test from "node:test";
import assert from "node:assert/strict";
import { insertCustomerNotification } from "./notifications";

test("customer notification inserts are parameterized and idempotent by user and event key", async () => {
  let captured: { sql: string; values: unknown[] } | undefined;
  const executor = {
    async query(sql: string, values: unknown[] = []) {
      captured = { sql, values };
      return { rowCount: 1 };
    }
  };

  await insertCustomerNotification(
    executor,
    "customer-123",
    "deposit:pay_123",
    "transaction",
    "Deposit successful",
    "Your verified deposit has been credited.",
    "pay_123"
  );

  assert.ok(captured);
  assert.match(captured.sql, /INSERT INTO customer_notifications/);
  assert.match(captured.sql, /ON CONFLICT\(user_id,event_key\) DO NOTHING/);
  assert.deepEqual(captured.values, [
    "customer-123",
    "deposit:pay_123",
    "transaction",
    "Deposit successful",
    "Your verified deposit has been credited.",
    "pay_123"
  ]);
  assert.equal(captured.sql.includes("customer-123"), false);
});

test("notification event keys, titles and messages are bounded before persistence", async () => {
  let values: unknown[] = [];
  const executor = {
    async query(_sql: string, params: unknown[] = []) {
      values = params;
      return { rowCount: 1 };
    }
  };

  await insertCustomerNotification(
    executor,
    "customer-456",
    "e".repeat(200),
    "security",
    "t".repeat(150),
    "m".repeat(600)
  );

  assert.equal(values[1], "e".repeat(160));
  assert.equal(values[3], "t".repeat(120));
  assert.equal(values[4], "m".repeat(500));
  assert.equal(values[5], null);
});

test("notification persistence errors propagate to the calling transaction", async () => {
  const executor = {
    async query() {
      throw new Error("database unavailable");
    }
  };

  await assert.rejects(
    insertCustomerNotification(executor, "customer-789", "kyc:sub-1:approved", "kyc", "Identity approved", "Your identity verification was approved."),
    /database unavailable/
  );
});
