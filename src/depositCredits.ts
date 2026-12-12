import { inTransaction } from "./db";
import { buildDepositJournalEntries } from "./ledger";

export interface VerifiedDeposit {
  reference: string;
  amount: number;
  currency: string;
  status: string;
}

/**
 * Atomically posts one independently verified Paystack deposit.
 * A payment must still be pending while its row is locked; every journal,
 * wallet and payment-state write commits or rolls back together.
 */
export async function creditVerifiedPayment(payment: VerifiedDeposit): Promise<boolean> {
  if (payment.status !== "success" || payment.currency !== "NGN" ||
      !Number.isSafeInteger(payment.amount) || payment.amount <= 0) return false;

  return inTransaction(async client => {
    const result = await client.query(
      "SELECT user_id,amount_kobo,status FROM payments WHERE reference=$1 FOR UPDATE",
      [payment.reference]
    );
    if (!result.rowCount || result.rows[0].status !== "pending") return false;
    const row = result.rows[0];
    if (Number(row.amount_kobo) !== payment.amount) {
      throw new Error("Verified amount does not match the pending deposit.");
    }

    const accounts = await client.query(
      "SELECT id,account_code FROM ledger_accounts WHERE currency='NGN' AND (user_id=$1 OR account_code='paystack_clearing_ngn') FOR UPDATE",
      [row.user_id]
    );
    const walletAccount = accounts.rows.find((account: { account_code: string }) =>
      account.account_code === "customer_wallet:" + row.user_id);
    const clearingAccount = accounts.rows.find((account: { account_code: string }) =>
      account.account_code === "paystack_clearing_ngn");
    if (!walletAccount || !clearingAccount) {
      throw new Error("Required ledger accounts are unavailable.");
    }

    const batch = await client.query(
      "INSERT INTO ledger_batches(reference,source_type,source_reference,amount_kobo,currency) VALUES($1,'paystack_deposit',$1,$2,'NGN') RETURNING id",
      [payment.reference, payment.amount]
    );
    const entries = buildDepositJournalEntries(clearingAccount.id, walletAccount.id, payment.amount);
    for (const entry of entries) {
      await client.query(
        "INSERT INTO ledger_entries(batch_id,account_id,direction,amount_kobo,currency) VALUES($1,$2,$3,$4,$5)",
        [batch.rows[0].id, entry.accountId, entry.direction, entry.amountKobo, entry.currency]
      );
    }

    const walletUpdate = await client.query(
      "UPDATE wallets SET balance_kobo=balance_kobo+$1 WHERE user_id=$2",
      [payment.amount, row.user_id]
    );
    if (walletUpdate.rowCount !== 1) throw new Error("Customer wallet is unavailable.");

    await client.query(
      "INSERT INTO wallet_ledger(user_id,reference,entry_type,amount_kobo) VALUES($1,$2,'deposit',$3)",
      [row.user_id, payment.reference, payment.amount]
    );
    await client.query(
      "UPDATE payments SET status='success',verified_at=NOW(),reconciliation_completed_at=NOW(),reconciliation_last_result='credited' WHERE reference=$1",
      [payment.reference]
    );
    await client.query(
      "INSERT INTO customer_notifications(user_id,event_key,category,title,message,reference) VALUES($1,$2,'transaction','Deposit successful',$3,$2) ON CONFLICT(user_id,event_key) DO NOTHING",
      [row.user_id, "deposit:" + payment.reference, "Your wallet has been credited with NGN " + (payment.amount / 100).toFixed(2) + "."]
    );
    return true;
  });
}
