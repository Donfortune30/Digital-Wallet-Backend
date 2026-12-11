export type LedgerDirection = "debit" | "credit";

export interface DepositJournalEntry {
  accountId: string;
  direction: LedgerDirection;
  amountKobo: number;
  currency: "NGN";
}

export function buildDepositJournalEntries(
  clearingAccountId: string,
  walletAccountId: string,
  amountKobo: number
): DepositJournalEntry[] {
  if (!clearingAccountId || !walletAccountId || clearingAccountId === walletAccountId) {
    throw new Error("Distinct ledger accounts are required.");
  }
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
    throw new Error("Ledger amount must be a positive safe integer.");
  }
  return [
    { accountId: clearingAccountId, direction: "debit", amountKobo, currency: "NGN" },
    { accountId: walletAccountId, direction: "credit", amountKobo, currency: "NGN" }
  ];
}
