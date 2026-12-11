import { pool } from "./db";
import { verifyPaystack } from "./paystack";
import { creditVerifiedPayment } from "./depositCredits";

const INTERVAL_MS = 60_000;
const MIN_PENDING_AGE_MS = 2 * 60_000;
const MAX_BATCH_SIZE = 5;
const MAX_ATTEMPTS = 8;
const LOCK_KEY = "731904260126";
const MAX_BACKOFF_SECONDS = 60 * 60;

export function reconciliationRetryDelaySeconds(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error("Attempt must be a positive integer.");
  return Math.min(60 * Math.pow(2, attempt - 1), MAX_BACKOFF_SECONDS);
}

/**
 * One worker pass. A session-level advisory lock ensures only one Render
 * instance performs provider lookups at a time. Payment row locks inside
 * creditVerifiedPayment serialize this worker against webhooks and user verify.
 */
export async function reconcilePendingDeposits(): Promise<{ scanned: number; credited: number }> {
  const lockClient = await pool.connect();
  let locked = false;
  let credited = 0;
  let scanned = 0;
  try {
    const lock = await lockClient.query(
      "SELECT pg_try_advisory_lock($1::bigint) AS acquired",
      [LOCK_KEY]
    );
    locked = lock.rows[0]?.acquired === true;
    if (!locked) return { scanned: 0, credited: 0 };

    const due = await lockClient.query(
      "SELECT reference,reconciliation_attempts FROM payments " +
      "WHERE status='pending' AND created_at <= NOW() - ($1::bigint * INTERVAL '1 millisecond') " +
      "AND reconciliation_attempts < $2 AND reconciliation_next_attempt_at <= NOW() " +
      "ORDER BY created_at ASC LIMIT $3",
      [MIN_PENDING_AGE_MS, MAX_ATTEMPTS, MAX_BATCH_SIZE]
    );
    scanned = due.rowCount ?? 0;

    for (const row of due.rows) {
      const attempt = Number(row.reconciliation_attempts) + 1;
      const retryAt = new Date(Date.now() + reconciliationRetryDelaySeconds(attempt) * 1000);
      const claimed = await lockClient.query(
        "UPDATE payments SET reconciliation_attempts=$2,reconciliation_last_attempt_at=NOW()," +
        "reconciliation_next_attempt_at=$3,reconciliation_last_result='checking' " +
        "WHERE reference=$1 AND status='pending' AND reconciliation_attempts=$4",
        [row.reference, attempt, retryAt, row.reconciliation_attempts]
      );
      if (claimed.rowCount !== 1) continue;

      try {
        const verified = await verifyPaystack(row.reference);
        if (verified.status === "success") {
          const didCredit = await creditVerifiedPayment(verified);
          if (didCredit) credited += 1;
          else {
            await lockClient.query(
              "UPDATE payments SET reconciliation_last_result='already_processed' " +
              "WHERE reference=$1 AND status='pending'",
              [row.reference]
            );
          }
        } else {
          const result = attempt >= MAX_ATTEMPTS ? "retry_exhausted" : "not_success";
          await lockClient.query(
            "UPDATE payments SET reconciliation_last_result=$2 WHERE reference=$1 AND status='pending'",
            [row.reference, result]
          );
        }
      } catch {
        const result = attempt >= MAX_ATTEMPTS ? "retry_exhausted" : "verification_error";
        await lockClient.query(
          "UPDATE payments SET reconciliation_last_result=$2 WHERE reference=$1 AND status='pending'",
          [row.reference, result]
        );
        // Deliberately omit payment references, provider bodies and customer data.
        console.warn("Pending deposit reconciliation attempt failed; safe retry scheduled.");
      }
    }
    return { scanned, credited };
  } finally {
    if (locked) {
      await lockClient.query("SELECT pg_advisory_unlock($1::bigint)", [LOCK_KEY]).catch(() => undefined);
    }
    lockClient.release();
  }
}

export function startDepositReconciliation(): void {
  if (process.env.PAYSTACK_SECRET_KEY?.startsWith("sk_test_") !== true) {
    console.warn("Deposit reconciliation is disabled: Paystack test-mode credentials are not configured.");
    return;
  }
  const timer = setInterval(() => {
    void reconcilePendingDeposits().catch(() => {
      console.error("Deposit reconciliation worker pass failed.");
    });
  }, INTERVAL_MS);
  timer.unref();
  console.log("Paystack test-mode deposit reconciliation worker scheduled.");
}
