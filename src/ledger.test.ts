import test from "node:test";
import assert from "node:assert/strict";
import { buildDepositJournalEntries } from "./ledger";

test("builds a balanced NGN deposit journal posting", () => {
  const entries = buildDepositJournalEntries("clearing-account", "customer-account", 250000);
  assert.deepEqual(entries, [
    { accountId: "clearing-account", direction: "debit", amountKobo: 250000, currency: "NGN" },
    { accountId: "customer-account", direction: "credit", amountKobo: 250000, currency: "NGN" }
  ]);
  const debits = entries.filter(entry => entry.direction === "debit").reduce((sum, entry) => sum + entry.amountKobo, 0);
  const credits = entries.filter(entry => entry.direction === "credit").reduce((sum, entry) => sum + entry.amountKobo, 0);
  assert.equal(debits, credits);
});

test("rejects invalid amounts and duplicate ledger accounts", () => {
  assert.throws(() => buildDepositJournalEntries("same", "same", 100));
  assert.throws(() => buildDepositJournalEntries("clearing", "wallet", 0));
  assert.throws(() => buildDepositJournalEntries("clearing", "wallet", Number.MAX_SAFE_INTEGER + 1));
});
