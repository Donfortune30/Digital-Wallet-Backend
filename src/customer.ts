import { Router } from "express";
import express from "express";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { pool, inTransaction } from "./db";
import { AuthRequest, requireAuth } from "./auth";
import { detectProfilePhotoMime } from "./profilePhoto";
import { detectKycDocumentMime, encryptKycDocument } from "./kycDocuments";
import { isValidCustomerPassword } from "./customerSecurity";
import { deriveAccountTier } from "./accountTier";
import { getVerifiedProfileLocks } from "./customerProfile";

const router = Router();
router.get("/support", async (_req, res) => {
  const [settings, faqs] = await Promise.all([
    pool.query("SELECT value FROM app_settings WHERE key='support'"),
    pool.query("SELECT id,question,answer FROM faqs ORDER BY position,id")
  ]);
  res.json({ support: settings.rows[0]?.value ?? {}, faqs: faqs.rows });
});
router.use(requireAuth);
router.get("/me/profile", async (req: AuthRequest, res) => {
  const result = await pool.query(
    "SELECT full_name,email,phone,address,account_status," +
    "COALESCE((SELECT array_agg(document_type) FROM kyc_submissions WHERE user_id=users.id AND status='approved'),ARRAY[]::varchar[]) AS approved_document_types," +
    "(SELECT status FROM kyc_submissions WHERE user_id=users.id ORDER BY submitted_at DESC LIMIT 1) AS latest_kyc_status " +
    "FROM users WHERE id=$1", [req.userId]
  );
  if (!result.rowCount) { res.status(404).json({ error: "Profile not found." }); return; }
  const { approved_document_types, ...profile } = result.rows[0];
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ profile: { ...profile, account_tier: deriveAccountTier(approved_document_types ?? []) } });
});

router.put("/me/profile/photo", express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "2mb" }), async (req: AuthRequest, res) => {
  if (!Buffer.isBuffer(req.body)) {
    res.status(415).json({ error: "Upload a JPEG, PNG or WebP profile photo." }); return;
  }
  const mimeType = detectProfilePhotoMime(req.body);
  if (!mimeType) {
    res.status(400).json({ error: "The image is invalid or exceeds the 2 MB upload limit." }); return;
  }
  const result = await pool.query(
    "UPDATE users SET avatar_data=$1,avatar_mime_type=$2,avatar_url=NULL,avatar_updated_at=NOW() WHERE id=$3 RETURNING avatar_updated_at",
    [req.body, mimeType, req.userId]
  );
  if (!result.rowCount) { res.status(404).json({ error: "Profile not found." }); return; }
  res.setHeader("Cache-Control", "private, no-store");
  res.status(200).json({ success: true, updatedAt: result.rows[0].avatar_updated_at });
});

router.get("/me/profile/photo", async (req: AuthRequest, res) => {
  const result = await pool.query("SELECT avatar_data,avatar_mime_type FROM users WHERE id=$1", [req.userId]);
  if (!result.rowCount) { res.status(404).json({ error: "Profile not found." }); return; }
  if (!result.rows[0].avatar_data) { res.sendStatus(404); return; }
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.type(result.rows[0].avatar_mime_type).send(result.rows[0].avatar_data);
});

router.delete("/me/profile/photo", async (req: AuthRequest, res) => {
  const result = await pool.query(
    "UPDATE users SET avatar_data=NULL,avatar_mime_type=NULL,avatar_updated_at=NULL,avatar_url=NULL WHERE id=$1 RETURNING id",
    [req.userId]
  );
  if (!result.rowCount) { res.status(404).json({ error: "Profile not found." }); return; }
  res.json({ success: true });
});

router.patch("/me/profile", async (req: AuthRequest, res) => {
  const parsed = z.object({
    fullName: z.string().trim().min(2).max(100),
    address: z.string().trim().max(300).default("")
  }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a valid name and address. Login email and phone require a separate verification process to change." }); return; }
  const update = await inTransaction(async client => {
    const current = await client.query(
      "SELECT full_name,address FROM users WHERE id=$1 FOR UPDATE", [req.userId]
    );
    if (!current.rowCount) return { kind: "missing" as const };
    const approvals = await client.query(
      "SELECT document_type,status FROM kyc_submissions WHERE user_id=$1 FOR UPDATE",
      [req.userId]
    );
    const locks = getVerifiedProfileLocks(approvals.rows
      .filter(row => row.status === "approved")
      .map(row => String(row.document_type)));
    if (locks.fullName && parsed.data.fullName !== current.rows[0].full_name) {
      return { kind: "verified-name" as const };
    }
    if (locks.address && parsed.data.address !== (current.rows[0].address ?? "")) {
      return { kind: "verified-address" as const };
    }
    const result = await client.query(
      "UPDATE users SET full_name=$1,address=$2 WHERE id=$3 RETURNING full_name,email,phone,address",
      [parsed.data.fullName, parsed.data.address, req.userId]
    );
    return { kind: "updated" as const, profile: result.rows[0] };
  });
  if (update.kind === "missing") { res.status(404).json({ error: "Profile not found." }); return; }
  if (update.kind === "verified-name") {
    res.status(409).json({ error: "Your name is locked because your identity has been verified. Contact support to request a verified identity correction." }); return;
  }
  if (update.kind === "verified-address") {
    res.status(409).json({ error: "Your address is locked because your proof of address has been approved. Contact support to request a verified address correction." }); return;
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ profile: update.profile });
});
const passwordChangeLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });
router.post("/me/password", passwordChangeLimiter, async (req: AuthRequest, res) => {
  const parsed = z.object({
    currentPassword: z.string().min(1).max(72),
    newPassword: z.string().min(10).max(72)
      .refine(isValidCustomerPassword, "Use 10 to 72 characters, letters and numbers, within bcrypt’s 72-byte limit.")
  }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "New password must be 10 to 72 characters, contain letters and numbers, and fit the secure password limit." }); return; }
  if (parsed.data.currentPassword === parsed.data.newPassword) {
    res.status(400).json({ error: "Choose a new password different from your current password." }); return;
  }
  const result = await pool.query("SELECT password_hash FROM users WHERE id=$1", [req.userId]);
  if (!result.rowCount || !(await bcrypt.compare(parsed.data.currentPassword, result.rows[0].password_hash))) {
    res.status(401).json({ error: "Current password is incorrect." }); return;
  }
  const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
  const updated = await pool.query("UPDATE users SET password_hash=$1,session_version=session_version+1 WHERE id=$2 AND password_hash=$3 RETURNING id", [passwordHash, req.userId, result.rows[0].password_hash]);
  if (!updated.rowCount) { res.status(409).json({ error: "Your password was changed by another request. Sign in again and retry." }); return; }
  await pool.query(
    "INSERT INTO customer_notifications(user_id,event_key,category,title,message) VALUES($1,$2,'security','Password changed','Your MARKPAY account password was changed. If you did not make this change, contact support immediately.') ON CONFLICT(user_id,event_key) DO NOTHING",
    [req.userId, "password-change:" + crypto.randomUUID()]
  );
  res.json({ success: true, sessionsRevoked: true, message: "Password updated. Sign in again with your new password." });
});
router.get("/me/kyc", async (req: AuthRequest, res) => {
  const result = await pool.query("SELECT id,document_type,status,submitted_at,reviewed_at,review_note FROM kyc_submissions WHERE user_id=$1 ORDER BY submitted_at DESC LIMIT 10", [req.userId]);
  res.json({ submissions: result.rows });
});
router.post("/me/kyc", express.raw({ type: ["application/pdf", "image/jpeg", "image/png", "image/webp"], limit: "5mb" }), async (req: AuthRequest, res) => {
  const documentType = z.enum(["national_id", "passport", "drivers_license", "voters_card", "proof_of_address"]).safeParse(req.header("x-kyc-document-type"));
  if (!documentType.success) { res.status(400).json({ error: "Choose a valid identity or proof-of-address document type." }); return; }
  if (documentType.data === "proof_of_address") {
    const identity = await pool.query(
      "SELECT 1 FROM kyc_submissions WHERE user_id=$1 AND status='approved' AND document_type IN ('national_id','passport','drivers_license','voters_card') LIMIT 1",
      [req.userId]
    );
    if (!identity.rowCount) {
      res.status(409).json({ error: "Complete Tier 2 identity verification before submitting proof of address." });
      return;
    }
  }
  if (!Buffer.isBuffer(req.body)) { res.status(415).json({ error: "Upload a PDF, JPEG, PNG or WebP identity document." }); return; }
  const mimeType = detectKycDocumentMime(req.body);
  if (!mimeType) { res.status(400).json({ error: "The identity document is invalid or exceeds the 5 MB limit." }); return; }
  let encrypted;
  try { encrypted = encryptKycDocument(req.body, mimeType); }
  catch { res.status(503).json({ error: "Secure document storage is not configured. Please try again later." }); return; }
  try {
    const submission = await inTransaction(async client => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [String(req.userId)]);
      const pending = await client.query("SELECT id FROM kyc_submissions WHERE user_id=$1 AND status='pending' LIMIT 1", [req.userId]);
      if (pending.rowCount) return null;
      const result = await client.query(
        "INSERT INTO kyc_submissions(user_id,document_type,document_reference,document_ciphertext,document_nonce,document_auth_tag,document_mime_type,document_size_bytes) VALUES($1,$2,'',$3,$4,$5,$6,$7) RETURNING id,document_type,status,submitted_at",
        [req.userId, documentType.data, encrypted.ciphertext, encrypted.nonce, encrypted.authTag, encrypted.mimeType, encrypted.sizeBytes]
      );
      await client.query(
        "INSERT INTO customer_notifications(user_id,event_key,category,title,message,reference) VALUES($1,$2,'kyc','Verification document received','Your document was received securely and is awaiting manual review.',$3) ON CONFLICT(user_id,event_key) DO NOTHING",
        [req.userId, "kyc:" + result.rows[0].id + ":submitted", result.rows[0].id]
      );
      return result.rows[0];
    });
    if (!submission) { res.status(409).json({ error: "You already have a KYC submission awaiting review." }); return; }
    res.setHeader("Cache-Control", "private, no-store");
    res.status(201).json({ submission, message: "Your document was received securely and is awaiting manual review. Your account tier changes only after approval." });
  } catch {
    res.status(503).json({ error: "Your KYC submission could not be saved. Please try again." });
  }
});
export default router;
