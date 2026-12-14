import { pool, inTransaction } from "./db";
import { monnifyBillsRequery, getMonnifyBillsEnvironment, hasMonnifyBillsCredentials } from "./monnifyBills";
import { BillPaymentState, assertBillPaymentTransition } from "./billPaymentLifecycle";

const INTERVAL_MS = 60_000;
const MIN_PENDING_AGE_MS = 30_000;
const MAX_BATCH_SIZE = 10;
const MAX_ATTEMPTS = 8;
const LOCK_KEY = "731904260127";
const MAX_BACKOFF_SECONDS = 60 * 60;

export function billPaymentReconciliationRetryDelaySeconds(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("Attempt must be a positive integer.");
  return Math.min(30 * Math.pow(2, attempt - 1), MAX_BACKOFF_SECONDS);
}

export function mapMonnifyBillStatus(status: "IN_PROGRESS" | "SUCCESS" | "FAILED"): BillPaymentState {
  return status === "SUCCESS" ? "succeeded" : status === "FAILED" ? "failed" : "pending";
}

/**
 * Poll only already-submitted merchant references. Requery is a status lookup,
 * never a second vend. A PostgreSQL advisory lock prevents duplicate workers
 * across Render instances; row locks serialize updates with customer requery.
 */
export async function reconcilePendingBillPayments(): Promise<{ scanned: number; updated: number }> {
  const lockClient = await pool.connect();
  let locked = false;
  let scanned = 0;
  let updated = 0;
  try {
    const lock = await lockClient.query("SELECT pg_try_advisory_lock($1::bigint) AS acquired", [LOCK_KEY]);
    locked = lock.rows[0]?.acquired === true;
    if (!locked) return { scanned: 0, updated: 0 };

    const due = await lockClient.query(
      "SELECT id,status,provider_reference,reconciliation_attempts FROM bill_payment_transactions " +
      "WHERE status IN ('submitted','pending') AND provider_reference IS NOT NULL " +
      "AND updated_at <= NOW() - ($1::bigint * INTERVAL '1 millisecond') " +
      "AND reconciliation_attempts < $2 AND reconciliation_next_attempt_at <= NOW() " +
      "ORDER BY updated_at ASC LIMIT $3",
      [MIN_PENDING_AGE_MS, MAX_ATTEMPTS, MAX_BATCH_SIZE]
    );
    scanned = due.rowCount ?? 0;

    for (const row of due.rows) {
      const attempt = Number(row.reconciliation_attempts) + 1;
      const retryAt = new Date(Date.now() + billPaymentReconciliationRetryDelaySeconds(attempt) * 1000);
      const claimed = await lockClient.query(
        "UPDATE bill_payment_transactions SET reconciliation_attempts=$2," +
        "reconciliation_last_attempt_at=NOW(),reconciliation_next_attempt_at=$3," +
        "reconciliation_last_result='checking' WHERE id=$1 AND status IN ('submitted','pending') " +
        "AND reconciliation_attempts=$4",
        [row.id, attempt, retryAt, row.reconciliation_attempts]
      );
      if (claimed.rowCount !== 1) continue;

      try {
        // provider_reference stores the merchant reference passed to Monnify vend;
        // Monnify's requery API requires that same reference.
        const providerStatus = await monnifyBillsRequery(String(row.provider_reference));
        const next = mapMonnifyBillStatus(providerStatus);
        const finalState = await inTransaction(async client => {
          const currentResult = await client.query(
            "SELECT status FROM bill_payment_transactions WHERE id=$1 FOR UPDATE", [row.id]
          );
          if (!currentResult.rowCount) return null;
          const current = currentResult.rows[0].status as BillPaymentState;
          if (current === "succeeded" || current === "failed" || current === "reversed") return current;
          if (current !== next) {
            assertBillPaymentTransition(current, next);
            await client.query(
              "UPDATE bill_payment_transactions SET status=$2,provider_response_code=$3 WHERE id=$1",
              [row.id, next, providerStatus]
            );
          }
          await client.query(
            "INSERT INTO bill_payment_transaction_events(transaction_id,event_type,from_status,to_status,provider_reference,metadata) " +
            "VALUES($1,'scheduled_provider_requery',$2,$3,$4,$5::jsonb)",
            [row.id, current, next, row.provider_reference, JSON.stringify({ providerStatus, attempt })]
          );
          return next;
        });
        const result = finalState === "succeeded" ? "reconciled_success"
          : finalState === "failed" ? "reconciled_failure"
          : finalState === "pending" && attempt >= MAX_ATTEMPTS ? "retry_exhausted"
          : finalState === "pending" ? "still_pending" : "terminal_or_missing";
        await lockClient.query(
          "UPDATE bill_payment_transactions SET reconciliation_last_result=$2 WHERE id=$1",
          [row.id, result]
        );
        if (finalState && finalState !== row.status) updated += 1;
      } catch {
        const result = attempt >= MAX_ATTEMPTS ? "retry_exhausted" : "provider_error";
        await lockClient.query(
          "UPDATE bill_payment_transactions SET reconciliation_last_result=$2 WHERE id=$1",
          [row.id, result]
        );
        // Never log merchant references, customer identifiers or provider response bodies.
        console.warn("Monnify bill-payment status reconciliation failed; retry remains scheduled.");
      }
    }
    return { scanned, updated };
  } finally {
    if (locked) {
      await lockClient.query("SELECT pg_advisory_unlock($1::bigint)", [LOCK_KEY]).catch(() => undefined);
    }
    lockClient.release();
  }
}

export function startBillPaymentReconciliation(): void {
  if (process.env.MONNIFY_BILLS_PAYMENT_ACTIVATED !== "true" || !hasMonnifyBillsCredentials()) {
    console.warn("Monnify bill-payment reconciliation is disabled until provider activation and credentials are configured.");
    return;
  }
  const environment = getMonnifyBillsEnvironment();
  const timer = setInterval(() => {
    void reconcilePendingBillPayments().catch(() => {
      console.error("Monnify bill-payment reconciliation worker pass failed.");
    });
  }, INTERVAL_MS);
  timer.unref();
  console.log("Monnify bill-payment status reconciliation scheduled (" + environment + ").");
}
