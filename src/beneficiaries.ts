import crypto from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AuthRequest, requireAuth } from "./auth";
import { pool } from "./db";
import { listNigerianBanks, resolveNigerianBankAccount } from "./bankAccounts";

const router = Router();
const saveLimit = rateLimit({ windowMs: 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });
const listLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const deleteLimit = rateLimit({ windowMs: 60_000, limit: 10, standardHeaders: true, legacyHeaders: false });

function key(): Buffer {
  const value = process.env.KYC_DOCUMENT_ENCRYPTION_KEY ?? "";
  const decoded = Buffer.from(value, "base64");
  if (decoded.length !== 32 || decoded.toString("base64").replace(/=+$/, "") !== value.replace(/=+$/, "")) {
    throw new Error("SECURE_STORAGE_NOT_CONFIGURED");
  }
  return decoded;
}

export function encryptBeneficiary(userId: string, accountNumber: string, accountName: string) {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), nonce);
  cipher.setAAD(Buffer.from(userId, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(JSON.stringify({ accountNumber, accountName }), "utf8"),
    cipher.final()
  ]);
  const fingerprint = crypto.createHmac("sha256", key())
    .update(userId).update(":").update(accountNumber).digest("hex");
  return { ciphertext, nonce, authTag: cipher.getAuthTag(), fingerprint };
}

export function decryptBeneficiary(userId: string, ciphertext: Buffer, nonce: Buffer, authTag: Buffer) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), nonce);
  decipher.setAAD(Buffer.from(userId, "utf8"));
  decipher.setAuthTag(authTag);
  const clear = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  const parsed = JSON.parse(clear) as { accountNumber: string; accountName: string };
  if (!/^\d{10}$/.test(parsed.accountNumber) || !parsed.accountName) throw new Error("INVALID_BENEFICIARY_RECORD");
  return parsed;
}

const saveSchema = z.object({
  accountNumber: z.string().regex(/^\d{10}$/),
  bankCode: z.string().regex(/^\d{2,10}$/),
  bankName: z.string().trim().min(2).max(120),
  consent: z.literal(true)
}).strict();

router.use(requireAuth);

router.get("/me/beneficiaries", listLimit, async (req: AuthRequest, res) => {
  const result = await pool.query(
    "SELECT id,bank_code,bank_name,account_last4,account_ciphertext,account_nonce,account_auth_tag,created_at FROM customer_beneficiaries WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50",
    [req.userId]
  );
  try {
    const beneficiaries = result.rows.map(row => {
      const details = decryptBeneficiary(req.userId!, row.account_ciphertext, row.account_nonce, row.account_auth_tag);
      return {
        id: row.id, bankCode: row.bank_code, bankName: row.bank_name,
        accountName: details.accountName, maskedAccountNumber: "••••" + row.account_last4,
        createdAt: row.created_at
      };
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ beneficiaries });
  } catch {
    res.status(503).json({ error: "Saved account details are temporarily unavailable." });
  }
});

router.post("/me/beneficiaries", saveLimit, async (req: AuthRequest, res) => {
  const parsed = saveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Verify the bank account and explicitly choose to save it." }); return;
  }
  try {
    const banks = await listNigerianBanks();
    const bank = banks.find(item => item.code === parsed.data.bankCode);
    if (!bank || bank.name.toLowerCase() !== parsed.data.bankName.toLowerCase()) {
      res.status(400).json({ error: "Choose a bank from the current verified bank list." }); return;
    }
    // Never trust an account name supplied by the app. Re-verify with Monnify on the server.
    const verified = await resolveNigerianBankAccount(parsed.data.accountNumber, parsed.data.bankCode);
    const encrypted = encryptBeneficiary(req.userId!, parsed.data.accountNumber, verified.accountName);
    const result = await pool.query(
      "INSERT INTO customer_beneficiaries(user_id,bank_code,bank_name,account_fingerprint,account_ciphertext,account_nonce,account_auth_tag,account_last4) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id,account_fingerprint) DO NOTHING RETURNING id,bank_code,bank_name,account_last4,created_at",
      [req.userId, parsed.data.bankCode, bank.name, encrypted.fingerprint, encrypted.ciphertext, encrypted.nonce, encrypted.authTag, parsed.data.accountNumber.slice(-4)]
    );
    if (!result.rowCount) {
      res.status(409).json({ error: "This beneficiary is already saved to your account." }); return;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.status(201).json({
      beneficiary: {
        id: result.rows[0].id, bankCode: result.rows[0].bank_code,
        bankName: result.rows[0].bank_name, accountName: verified.accountName,
        maskedAccountNumber: "••••" + result.rows[0].account_last4,
        createdAt: result.rows[0].created_at
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message === "SECURE_STORAGE_NOT_CONFIGURED") {
      res.status(503).json({ error: "Secure beneficiary storage is not configured." }); return;
    }
    const reason = error instanceof Error ? error.message : "unknown";
    console.warn("Beneficiary save failed", { reason: ["MONNIFY_AUTH_FAILED","MONNIFY_RESOLUTION_FAILED","MONNIFY_PROVIDER_UNAVAILABLE","TimeoutError","AbortError"].includes(reason) ? reason : "secure_save_failed" });
    res.status(502).json({ error: "The account could not be verified and saved. Please try again." });
  }
});

router.delete("/me/beneficiaries/:id", deleteLimit, async (req: AuthRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(400).json({ error: "Invalid saved beneficiary." }); return; }
  const result = await pool.query("DELETE FROM customer_beneficiaries WHERE id=$1 AND user_id=$2 RETURNING id", [id.data, req.userId]);
  if (!result.rowCount) { res.status(404).json({ error: "Saved beneficiary not found." }); return; }
  res.json({ success: true });
});

export default router;
