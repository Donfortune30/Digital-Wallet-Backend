import { Router } from "express";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AuthRequest, requireAuth } from "./auth";
import { inTransaction, pool } from "./db";

const router = Router();
const pinAttemptLimit = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });
const pinRecoveryLimit = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });

export function isValidTransactionPin(value: string): boolean {
  return /^\d{4}$/.test(value);
}

export function nextTransactionPinFailure(failedAttempts: number): { failedAttempts: number; shouldLock: boolean } {
  const next = Math.max(0, Math.trunc(failedAttempts)) + 1;
  return { failedAttempts: Math.min(next, 5), shouldLock: next >= 5 };
}

const pinSchema = z.string().regex(/^\d{4}$/);

router.use(requireAuth);

router.get("/me/transaction-pin/status", async (req: AuthRequest, res) => {
  const result = await pool.query(
    "SELECT transaction_pin_hash IS NOT NULL AS is_set, transaction_pin_locked_until, transaction_pin_digits FROM users WHERE id=$1",
    [req.userId]
  );
  if (!result.rowCount) { res.status(404).json({ error: "Account not found." }); return; }
  const lockedUntil = result.rows[0].transaction_pin_locked_until as Date | null;
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ isSet: result.rows[0].is_set === true, isLocked: !!lockedUntil && lockedUntil.getTime() > Date.now(), pinDigits: result.rows[0].is_set ? 4 : null });
});

router.post("/me/transaction-pin", pinRecoveryLimit, async (req: AuthRequest, res) => {
  const parsed = z.object({ currentPassword: z.string().min(1).max(72), pin: pinSchema }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter your account password and a valid four-digit transaction PIN." }); return; }
  const user = await pool.query("SELECT password_hash,transaction_pin_hash FROM users WHERE id=$1", [req.userId]);
  if (!user.rowCount || !(await bcrypt.compare(parsed.data.currentPassword, user.rows[0].password_hash))) {
    res.status(401).json({ error: "Your account password is incorrect." }); return;
  }
  if (user.rows[0].transaction_pin_hash) { res.status(409).json({ error: "A transaction PIN already exists. Change or reset it instead." }); return; }
  const hash = await bcrypt.hash(parsed.data.pin, 12);
  const updated = await pool.query(
    "UPDATE users SET transaction_pin_hash=$1,transaction_pin_digits=4,transaction_pin_failed_attempts=0,transaction_pin_locked_until=NULL WHERE id=$2 AND transaction_pin_hash IS NULL RETURNING id",
    [hash, req.userId]
  );
  if (!updated.rowCount) { res.status(409).json({ error: "A transaction PIN was set in another request. Refresh and try again." }); return; }
  res.status(201).json({ success: true, isSet: true });
});

export async function verifyTransactionPinForBillPayment(
  userId: string, pin: string
): Promise<"valid" | "invalid" | "locked" | "not_set"> {
  if (!isValidTransactionPin(pin)) return "invalid";
  return verifyAndUpdatePin(userId, pin);
}

async function verifyAndUpdatePin(userId: string, pin: string): Promise<"valid" | "invalid" | "locked" | "not_set"> {
  return inTransaction(async client => {
    const result = await client.query(
      "SELECT transaction_pin_hash,transaction_pin_failed_attempts,transaction_pin_locked_until FROM users WHERE id=$1 FOR UPDATE",
      [userId]
    );
    if (!result.rowCount || !result.rows[0].transaction_pin_hash) return "not_set";
    const row = result.rows[0];
    const lockedUntil = row.transaction_pin_locked_until as Date | null;
    if (lockedUntil && lockedUntil.getTime() > Date.now()) return "locked";
    const matches = await bcrypt.compare(pin, row.transaction_pin_hash);
    if (matches) {
      await client.query("UPDATE users SET transaction_pin_failed_attempts=0,transaction_pin_locked_until=NULL WHERE id=$1", [userId]);
      return "valid";
    }
    const next = nextTransactionPinFailure(Number(row.transaction_pin_failed_attempts));
    if (next.shouldLock) {
      await client.query("UPDATE users SET transaction_pin_failed_attempts=0,transaction_pin_locked_until=NOW()+INTERVAL '15 minutes' WHERE id=$1", [userId]);
      return "locked";
    } else {
      await client.query("UPDATE users SET transaction_pin_failed_attempts=$1 WHERE id=$2", [next.failedAttempts, userId]);
    }
    return "invalid";
  });
}

function sendPinFailure(res: import("express").Response, result: "invalid" | "locked" | "not_set"): void {
  if (result === "not_set") { res.status(409).json({ error: "Set your transaction PIN before authorizing this action." }); return; }
  if (result === "locked") { res.status(423).json({ error: "Transaction PIN is temporarily locked. Try again in 15 minutes." }); return; }
  res.status(401).json({ error: "Incorrect transaction PIN." });
}

router.post("/me/transaction-pin/verify", pinAttemptLimit, async (req: AuthRequest, res) => {
  const parsed = z.object({ pin: pinSchema }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter your four-digit transaction PIN." }); return; }
  const outcome = await verifyAndUpdatePin(req.userId!, parsed.data.pin);
  if (outcome !== "valid") { sendPinFailure(res, outcome); return; }
  res.setHeader("Cache-Control", "no-store");
  res.json({ verified: true });
});

router.put("/me/transaction-pin", pinAttemptLimit, async (req: AuthRequest, res) => {
  const parsed = z.object({ currentPin: pinSchema, newPin: pinSchema }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter your current and new four-digit transaction PINs." }); return; }
  if (parsed.data.currentPin === parsed.data.newPin) { res.status(400).json({ error: "Choose a different transaction PIN." }); return; }
  const outcome = await inTransaction(async client => {
    const result = await client.query(
      "SELECT transaction_pin_hash,transaction_pin_failed_attempts,transaction_pin_locked_until FROM users WHERE id=$1 FOR UPDATE",
      [req.userId]
    );
    if (!result.rowCount || !result.rows[0].transaction_pin_hash) return "not_set" as const;
    const row = result.rows[0];
    const lockedUntil = row.transaction_pin_locked_until as Date | null;
    if (lockedUntil && lockedUntil.getTime() > Date.now()) return "locked" as const;
    if (!(await bcrypt.compare(parsed.data.currentPin, row.transaction_pin_hash))) {
      const next = nextTransactionPinFailure(Number(row.transaction_pin_failed_attempts));
      if (next.shouldLock) {
        await client.query("UPDATE users SET transaction_pin_failed_attempts=0,transaction_pin_locked_until=NOW()+INTERVAL '15 minutes' WHERE id=$1", [req.userId]);
        return "locked" as const;
      } else {
        await client.query("UPDATE users SET transaction_pin_failed_attempts=$1 WHERE id=$2", [next.failedAttempts, req.userId]);
      }
      return "invalid" as const;
    }
    const hash = await bcrypt.hash(parsed.data.newPin, 12);
    await client.query("UPDATE users SET transaction_pin_hash=$1,transaction_pin_digits=4,transaction_pin_failed_attempts=0,transaction_pin_locked_until=NULL WHERE id=$2", [hash, req.userId]);
    return "valid" as const;
  });
  if (outcome !== "valid") { sendPinFailure(res, outcome); return; }
  res.json({ success: true, isSet: true });
});

router.post("/me/transaction-pin/reset", pinRecoveryLimit, async (req: AuthRequest, res) => {
  const parsed = z.object({ currentPassword: z.string().min(1).max(72), newPin: pinSchema }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter your account password and a valid new four-digit transaction PIN." }); return; }
  const user = await pool.query("SELECT password_hash,transaction_pin_hash FROM users WHERE id=$1", [req.userId]);
  if (!user.rowCount || !(await bcrypt.compare(parsed.data.currentPassword, user.rows[0].password_hash))) {
    res.status(401).json({ error: "Your account password is incorrect." }); return;
  }
  if (user.rows[0].transaction_pin_hash &&
      await bcrypt.compare(parsed.data.newPin, user.rows[0].transaction_pin_hash)) {
    res.status(400).json({ error: "Choose a transaction PIN different from your previous PIN." }); return;
  }
  const hash = await bcrypt.hash(parsed.data.newPin, 12);
  await pool.query(
    "UPDATE users SET transaction_pin_hash=$1,transaction_pin_digits=4,transaction_pin_failed_attempts=0,transaction_pin_locked_until=NULL WHERE id=$2",
    [hash, req.userId]
  );
  res.json({ success: true, isSet: true });
});

export default router;
