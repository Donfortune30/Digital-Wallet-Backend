import { Router } from "express";
import crypto from "node:crypto";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { pool } from "./db";
import { AuthRequest, requireAuth } from "./auth";

const router = Router();
router.use(requireAuth);
const verificationLimit = rateLimit({ windowMs: 15 * 60_000, limit: 3, standardHeaders: true, legacyHeaders: false });

router.post("/request", verificationLimit, async (req: AuthRequest, res) => {
  const configuredEmail = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ADMIN_VERIFICATION_FROM;
  if (!configuredEmail || !apiKey || !from) {
    res.status(503).json({ error: "Admin email verification is not configured. Contact the operator." }); return;
  }
  try {
    const user = await pool.query("SELECT email FROM users WHERE id=$1 AND account_status='active'", [req.userId]);
    if (!user.rowCount || String(user.rows[0].email).toLowerCase() !== configuredEmail) {
      res.status(403).json({ error: "This account is not eligible for Super Admin setup." }); return;
    }
    const code = crypto.randomInt(0, 1_000_000).toString().padStart(6, "0");
    const hash = crypto.createHash("sha256").update(String(req.userId) + ":" + code).digest("hex");
    await pool.query(
      "INSERT INTO admin_email_verification_codes(user_id,code_hash,expires_at,attempts) VALUES($1,$2,NOW()+INTERVAL '10 minutes',0) ON CONFLICT(user_id) DO UPDATE SET code_hash=EXCLUDED.code_hash,expires_at=EXCLUDED.expires_at,attempts=0,created_at=NOW()",
      [req.userId, hash]
    );
    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [configuredEmail],
        subject: "Your Wallet Admin verification code",
        text: "Your one-time Super Admin verification code is " + code + ". It expires in 10 minutes. If you did not request this, ignore this email."
      })
    });
    if (!response.ok) {
      const providerBody = await response.text().catch(() => "");
      let providerMessage = "Unspecified email provider error";
      try {
        const parsed = JSON.parse(providerBody) as { message?: unknown; name?: unknown };
        providerMessage = [parsed.name, parsed.message].filter(v => typeof v === "string").join(": ").slice(0, 400) || providerMessage;
      } catch {
        if (providerBody) providerMessage = providerBody.slice(0, 400);
      }
      console.error("Admin verification email provider rejected request:", { status: response.status, message: providerMessage });
      await pool.query("DELETE FROM admin_email_verification_codes WHERE user_id=$1", [req.userId]);
      res.status(502).json({ error: "Verification email could not be sent. Check the email provider configuration." }); return;
    }
    res.status(200).json({ success: true, message: "A verification code was sent to the configured Super Admin email." });
  } catch (error) {
    console.error("Admin verification email request failed:", error instanceof Error ? error.message : "unknown error");
    res.status(503).json({ error: "Verification email could not be sent." });
  }
});

router.post("/confirm", verificationLimit, async (req: AuthRequest, res) => {
  const parsed = z.object({ code: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter the six-digit verification code." }); return; }
  try {
    const user = await pool.query("SELECT email FROM users WHERE id=$1 AND account_status='active'", [req.userId]);
    const configuredEmail = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
    if (!user.rowCount || !configuredEmail || String(user.rows[0].email).toLowerCase() !== configuredEmail) {
      res.status(403).json({ error: "This account is not eligible for Super Admin setup." }); return;
    }
    const hash = crypto.createHash("sha256").update(String(req.userId) + ":" + parsed.data.code).digest("hex");
    const result = await pool.query(
      "UPDATE admin_email_verification_codes SET attempts=attempts+1 WHERE user_id=$1 AND expires_at>NOW() AND attempts<5 RETURNING code_hash",
      [req.userId]
    );
    if (!result.rowCount) { res.status(400).json({ error: "Verification code is invalid, expired, or locked." }); return; }
    const expected = Buffer.from(String(result.rows[0].code_hash));
    const supplied = Buffer.from(hash);
    if (expected.length !== supplied.length || !crypto.timingSafeEqual(expected, supplied)) {
      res.status(400).json({ error: "Verification code is invalid or expired." }); return;
    }
    await pool.query("UPDATE users SET email_verified_at=NOW() WHERE id=$1", [req.userId]);
    await pool.query("DELETE FROM admin_email_verification_codes WHERE user_id=$1", [req.userId]);
    res.json({ success: true, message: "Email ownership verified. You may now initialize Super Admin access." });
  } catch {
    res.status(503).json({ error: "Email verification could not be completed." });
  }
});

export default router;
