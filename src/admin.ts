import express, { Router, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { z } from "zod";
import { pool, inTransaction } from "./db";
import { AuthRequest, requireAuth } from "./auth";
import { decryptKycDocument } from "./kycDocuments";
import { detectProfilePhotoMime } from "./profilePhoto";
import { isValidCustomerPassword } from "./customerSecurity";

const router = Router();
const adminOnly = (req: AuthRequest, res: Response, next: NextFunction): void => {
  void pool.query("SELECT role,account_status FROM users WHERE id=$1", [req.userId])
    .then(result => {
      const user = result.rows[0];
      if (!user || user.account_status !== "active") { res.status(403).json({ error: "Active account required." }); return; }
      if (!["admin", "super_admin"].includes(user.role)) { res.status(403).json({ error: "Administrator access required." }); return; }
      next();
    }).catch(() => res.status(503).json({ error: "Administrator access is temporarily unavailable." }));
};

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function audit(actorId: string, action: string, targetId: string | null, reason: string, metadata: object = {}): Promise<void> {
  await pool.query(
    "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,$2,$3,$4,$5)",
    [actorId, action, targetId, reason, JSON.stringify(metadata)]
  );
}

// Limit attempts against the one-time operator bootstrap secret, even for authenticated accounts.
const adminBootstrapLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });

// One-time bootstrap: requires a logged-in account, matching configured email, and an operator-held secret.
router.post("/bootstrap", adminBootstrapLimiter, requireAuth, async (req: AuthRequest, res) => {
  const configuredEmail = process.env.SUPER_ADMIN_EMAIL?.trim().toLowerCase();
  const bootstrapSecret = process.env.SUPER_ADMIN_BOOTSTRAP_TOKEN ?? "";
  const supplied = req.header("x-admin-bootstrap-token") ?? "";
  if (!configuredEmail || bootstrapSecret.length < 32 || !safeEqual(supplied, bootstrapSecret)) {
    res.status(403).json({ error: "Bootstrap authorization failed." }); return;
  }
  try {
    const initialized = await inTransaction(async client => {
      // Serialize first-time setup so two requests cannot create competing Super Admins.
      await client.query("SELECT pg_advisory_xact_lock(74190261)");
      const count = await client.query("SELECT COUNT(*)::int AS count FROM users WHERE role='super_admin'");
      if (count.rows[0].count > 0) return "already_initialized" as const;
      const promoted = await client.query(
        "UPDATE users SET role='super_admin',email_verified_at=COALESCE(email_verified_at,NOW()) WHERE id=$1 AND lower(email)=$2 AND account_status='active' RETURNING id,email",
        [req.userId, configuredEmail]
      );
      if (!promoted.rowCount) return "not_eligible" as const;
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,$2,$3,$4,$5)",
        [req.userId, "super_admin_bootstrap", req.userId, "Initial Super Admin setup using one-time operator token", JSON.stringify({ method: "bootstrap_token" })]
      );
      return "initialized" as const;
    });
    if (initialized === "already_initialized") { res.status(409).json({ error: "Super Admin has already been initialized." }); return; }
    if (initialized === "not_eligible") { res.status(403).json({ error: "Sign in with the configured Super Admin email and an active account." }); return; }
    res.status(200).json({ success: true, role: "super_admin" });
  } catch { res.status(500).json({ error: "Super Admin setup could not be completed." }); }
});

const superAdminOnly = (req: AuthRequest, res: Response, next: NextFunction): void => {
  void pool.query("SELECT role,account_status FROM users WHERE id=$1", [req.userId])
    .then(result => {
      const user = result.rows[0];
      if (!user || user.account_status !== "active" || user.role !== "super_admin") {
        res.status(403).json({ error: "Super Admin access is required to view administrator audit records." }); return;
      }
      next();
    }).catch(() => res.status(503).json({ error: "Audit access is temporarily unavailable." }));
};

router.use(requireAuth, adminOnly);

router.get("/me", async (req: AuthRequest, res) => {
  const result = await pool.query("SELECT id,full_name,email,phone,avatar_url,avatar_updated_at,role FROM users WHERE id=$1", [req.userId]);
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ admin: result.rows[0] });
});

router.put("/me/photo", express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "2mb" }), async (req: AuthRequest, res) => {
  if (!Buffer.isBuffer(req.body)) { res.status(415).json({ error: "Upload a JPEG, PNG or WebP profile photo." }); return; }
  const mimeType = detectProfilePhotoMime(req.body);
  if (!mimeType) { res.status(400).json({ error: "The image is invalid or exceeds the 2 MB upload limit." }); return; }
  const result = await inTransaction(async client => {
    const updated = await client.query(
      "UPDATE users SET avatar_data=$1,avatar_mime_type=$2,avatar_url=NULL,avatar_updated_at=NOW() WHERE id=$3 RETURNING avatar_updated_at",
      [req.body, mimeType, req.userId]
    );
    if (!updated.rowCount) return null;
    await client.query(
      "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,'admin_profile_photo_updated',$1,'Administrator updated profile photo',$2)",
      [req.userId, JSON.stringify({ mimeType, bytes: req.body.length })]
    );
    return updated.rows[0].avatar_updated_at;
  });
  if (!result) { res.status(404).json({ error: "Administrator profile not found." }); return; }
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ success: true, updatedAt: result });
});

router.get("/me/photo", async (req: AuthRequest, res) => {
  const result = await pool.query("SELECT avatar_data,avatar_mime_type FROM users WHERE id=$1", [req.userId]);
  if (!result.rowCount) { res.status(404).json({ error: "Administrator profile not found." }); return; }
  if (!result.rows[0].avatar_data) { res.sendStatus(404); return; }
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.type(result.rows[0].avatar_mime_type).send(result.rows[0].avatar_data);
});

router.delete("/me/photo", async (req: AuthRequest, res) => {
  await inTransaction(async client => {
    await client.query("UPDATE users SET avatar_data=NULL,avatar_mime_type=NULL,avatar_updated_at=NULL,avatar_url=NULL WHERE id=$1", [req.userId]);
    await client.query(
      "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,'admin_profile_photo_removed',$1,'Administrator removed profile photo',$2)",
      [req.userId, JSON.stringify({ removed: true })]
    );
  });
  res.json({ success: true });
});

router.patch("/me/profile", async (req: AuthRequest, res) => {
  const parsed = z.object({
    full_name: z.string().trim().min(2).max(100),
    phone: z.string().trim().regex(/^0[789][01]\d{8}$/)
  }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a valid full name and Nigerian phone number." }); return; }
  try {
    const outcome = await inTransaction(async client => {
      const actor = await client.query("SELECT role,account_status FROM users WHERE id=$1 FOR UPDATE", [req.userId]);
      if (!actor.rowCount || actor.rows[0].account_status !== "active" || !["admin", "super_admin"].includes(actor.rows[0].role)) return { kind: "forbidden" as const };
      const updated = await client.query(
        "UPDATE users SET full_name=$1,phone=$2 WHERE id=$3 RETURNING id,full_name,email,phone,avatar_url,role",
        [parsed.data.full_name, parsed.data.phone, req.userId]
      );
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,'admin_profile_updated',$1,'Administrator updated own profile',$2)",
        [req.userId, JSON.stringify({ fields: ["full_name", "phone"] })]
      );
      return { kind: "updated" as const, admin: updated.rows[0] };
    });
    if (outcome.kind === "forbidden") { res.status(403).json({ error: "Active administrator access is required." }); return; }
    res.json({ success: true, admin: outcome.admin });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") { res.status(409).json({ error: "That phone number is already registered." }); return; }
    res.status(503).json({ error: "Administrator profile could not be updated. Please try again." });
  }
});

const adminPasswordLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });
router.patch("/me/password", adminPasswordLimiter, async (req: AuthRequest, res) => {
  const parsed = z.object({
    currentPassword: z.string().min(1).max(72),
    newPassword: z.string().min(10).max(72).refine(isValidCustomerPassword, "Use 10 to 72 characters, letters and numbers, within the secure password limit.")
  }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter your current password and a new password of at least 10 characters." }); return; }
  try {
    const current = await pool.query("SELECT password_hash,role,account_status FROM users WHERE id=$1", [req.userId]);
    const user = current.rows[0];
    if (!user || user.account_status !== "active" || !["admin", "super_admin"].includes(user.role)) { res.status(403).json({ error: "Active administrator access is required." }); return; }
    if (!(await bcrypt.compare(parsed.data.currentPassword, user.password_hash))) { res.status(400).json({ error: "Current password is incorrect." }); return; }
    if (parsed.data.currentPassword === parsed.data.newPassword || await bcrypt.compare(parsed.data.newPassword, user.password_hash)) { res.status(400).json({ error: "Choose a new password different from your current password." }); return; }
    const passwordHash = await bcrypt.hash(parsed.data.newPassword, 12);
    const updated = await inTransaction(async client => {
      const locked = await client.query("SELECT password_hash,role,account_status FROM users WHERE id=$1 FOR UPDATE", [req.userId]);
      if (!locked.rowCount || locked.rows[0].password_hash !== user.password_hash || locked.rows[0].account_status !== "active" || !["admin", "super_admin"].includes(locked.rows[0].role)) return false;
      await client.query("UPDATE users SET password_hash=$1,session_version=COALESCE(session_version,0)+1 WHERE id=$2", [passwordHash, req.userId]);
      await client.query("UPDATE customer_sessions SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL", [req.userId]);
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,'admin_password_changed',$1,'Administrator changed own password',$2)",
        [req.userId, JSON.stringify({ sessionsRevoked: true })]
      );
      return true;
    });
    if (!updated) { res.status(409).json({ error: "Your account changed during this request. Sign in again and retry." }); return; }
    res.json({ success: true, requiresReauthentication: true });
  } catch {
    res.status(503).json({ error: "Administrator password could not be changed. Please try again." });
  }
});

router.get("/overview", async (_req, res) => {
  const [customers, suspended, kyc, payments] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role='customer'"),
    pool.query("SELECT COUNT(*)::int AS count FROM users WHERE role='customer' AND account_status='suspended'"),
    pool.query("SELECT COUNT(*)::int AS count FROM kyc_submissions k JOIN users u ON u.id=k.user_id WHERE u.role='customer' AND k.status='pending'"),
    pool.query("SELECT COUNT(*)::int AS count, COALESCE(SUM(p.amount_kobo),0)::text AS volume FROM payments p JOIN users u ON u.id=p.user_id WHERE u.role='customer' AND p.status='success'")
  ]);
  res.json({ customers: customers.rows[0].count, suspended: suspended.rows[0].count, pendingKyc: kyc.rows[0].count, successfulPayments: payments.rows[0].count, successfulVolumeKobo: payments.rows[0].volume });
});

export function parseAnalyticsDays(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const parsed = z.coerce.number().int().refine(days => [7, 30, 90].includes(days)).safeParse(value);
  return parsed.success ? parsed.data : null;
}

router.get("/analytics", async (req, res) => {
  const days = parseAnalyticsDays(req.query.days ?? "30");
  if (days === null) { res.status(400).json({ error: "Choose an analytics range of 7, 30 or 90 days." }); return; }
  try {
    const [daily, summary, statuses] = await Promise.all([
      pool.query("WITH date_series AS (SELECT generate_series(CURRENT_DATE - ($1::int - 1), CURRENT_DATE, interval '1 day')::date AS day), customer_daily AS (SELECT created_at::date AS day, COUNT(*)::int AS customers FROM users WHERE role='customer' AND created_at >= CURRENT_DATE - ($1::int - 1) AND created_at < CURRENT_DATE + interval '1 day' GROUP BY created_at::date), payment_daily AS (SELECT p.created_at::date AS day, COUNT(*)::int AS payments, COUNT(*) FILTER (WHERE p.status='success')::int AS successful_payments, COALESCE(SUM(p.amount_kobo) FILTER (WHERE p.status='success'),0)::text AS successful_volume_kobo FROM payments p JOIN users u ON u.id=p.user_id WHERE u.role='customer' AND p.created_at >= CURRENT_DATE - ($1::int - 1) AND p.created_at < CURRENT_DATE + interval '1 day' GROUP BY p.created_at::date) SELECT to_char(d.day,'YYYY-MM-DD') AS date, COALESCE(c.customers,0)::int AS new_customers, COALESCE(p.payments,0)::int AS payments, COALESCE(p.successful_payments,0)::int AS successful_payments, COALESCE(p.successful_volume_kobo,'0') AS successful_volume_kobo FROM date_series d LEFT JOIN customer_daily c ON c.day=d.day LEFT JOIN payment_daily p ON p.day=d.day ORDER BY d.day ASC", [days]),
      pool.query("SELECT (SELECT COUNT(*)::int FROM users WHERE role='customer' AND created_at >= CURRENT_DATE - ($1::int - 1) AND created_at < CURRENT_DATE + interval '1 day') AS new_customers, COUNT(*)::int AS payments, COUNT(*) FILTER (WHERE p.status='success')::int AS successful_payments, COALESCE(SUM(p.amount_kobo) FILTER (WHERE p.status='success'),0)::text AS successful_volume_kobo FROM payments p JOIN users u ON u.id=p.user_id WHERE u.role='customer' AND p.created_at >= CURRENT_DATE - ($1::int - 1) AND p.created_at < CURRENT_DATE + interval '1 day'", [days]),
      pool.query("SELECT p.status, COUNT(*)::int AS count FROM payments p JOIN users u ON u.id=p.user_id WHERE u.role='customer' AND p.created_at >= CURRENT_DATE - ($1::int - 1) AND p.created_at < CURRENT_DATE + interval '1 day' GROUP BY p.status ORDER BY count DESC, p.status ASC", [days])
    ]);
    res.json({ days, summary: summary.rows[0], daily: daily.rows, paymentStatuses: statuses.rows });
  } catch {
    res.status(503).json({ error: "Analytics are temporarily unavailable. Please try again." });
  }
});

router.get("/customers", async (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  const status = ["active", "suspended"].includes(String(req.query.status)) ? String(req.query.status) : "";
  const page = Math.max(1, Math.min(100000, Number.parseInt(String(req.query.page ?? "1"), 10) || 1));
  const limit = Math.max(1, Math.min(50, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
  const values = [q, status];
  const where = "role='customer' AND ($1='' OR full_name ILIKE '%'||$1||'%' OR email ILIKE '%'||$1||'%' OR phone ILIKE '%'||$1||'%') AND ($2='' OR account_status=$2)";
  const [count, result] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS total FROM users WHERE " + where, values),
    pool.query("SELECT id,full_name,email,phone,role,account_status,created_at FROM users WHERE " + where + " ORDER BY created_at DESC LIMIT $3 OFFSET $4", [...values, limit, (page - 1) * limit])
  ]);
  const total = count.rows[0].total;
  res.json({ customers: result.rows, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

router.get("/customers/:id", async (req, res) => {
  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) { res.status(404).json({ error: "Customer not found." }); return; }
  const customerId = parsedId.data;
  try {
    const [customer, wallet, payments, ledger, kyc] = await Promise.all([
      pool.query(
        "SELECT id,full_name,email,phone,address,avatar_url,role,account_status,created_at FROM users WHERE id=$1 AND role='customer'",
        [customerId]
      ),
      pool.query(
        "SELECT currency,balance_kobo,created_at FROM wallets WHERE user_id=$1",
        [customerId]
      ),
      pool.query(
        "SELECT reference,amount_kobo,currency,status,created_at,verified_at FROM payments WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10",
        [customerId]
      ),
      pool.query(
        "SELECT reference,entry_type,amount_kobo,created_at FROM wallet_ledger WHERE user_id=$1 ORDER BY created_at DESC LIMIT 10",
        [customerId]
      ),
      pool.query(
        "SELECT document_type,status,submitted_at,reviewed_at,review_note FROM kyc_submissions WHERE user_id=$1 ORDER BY submitted_at DESC LIMIT 10",
        [customerId]
      )
    ]);
    if (!customer.rowCount) { res.status(404).json({ error: "Customer not found." }); return; }
    res.json({
      customer: customer.rows[0],
      wallet: wallet.rows[0] ?? null,
      recentPayments: payments.rows,
      recentLedgerEntries: ledger.rows,
      kycSubmissions: kyc.rows
    });
  } catch {
    res.status(503).json({ error: "Customer details are temporarily unavailable." });
  }
});

router.patch("/customers/:id/contact", async (req: AuthRequest, res) => {
  const parsed = z.object({
    full_name: z.string().trim().min(2).max(120),
    phone: z.string().trim().max(30).regex(/^[+0-9(). -]*$/),
    address: z.string().trim().max(300)
  }).strict().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Enter a valid customer name, phone number and address." }); return;
  }
  const customerId = z.string().uuid().safeParse(req.params.id);
  if (!customerId.success) { res.status(404).json({ error: "Customer not found." }); return; }
  try {
    const outcome = await inTransaction(async client => {
      const actor = await client.query(
        "SELECT role FROM users WHERE id=$1 AND account_status='active' FOR SHARE",
        [req.userId]
      );
      if (actor.rows[0]?.role !== "super_admin") return { kind: "forbidden" as const };
      const updated = await client.query(
        "UPDATE users SET full_name=$1,phone=$2,address=$3 WHERE id=$4 AND role='customer' RETURNING id,full_name,email,phone,address",
        [parsed.data.full_name, parsed.data.phone, parsed.data.address, customerId.data]
      );
      if (!updated.rowCount) return { kind: "not_found" as const };
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,$2,$3,$4,$5)",
        [req.userId, "customer_contact_updated", customerId.data, "Customer contact details updated",
          JSON.stringify({ fields: ["full_name", "phone", "address"] })]
      );
      return { kind: "updated" as const, customer: updated.rows[0] };
    });
    if (outcome.kind === "forbidden") {
      res.status(403).json({ error: "Super Admin access is required to edit customer contact details." }); return;
    }
    if (outcome.kind === "not_found") { res.status(404).json({ error: "Customer not found." }); return; }
    res.json({ success: true, customer: outcome.customer });
  } catch {
    res.status(503).json({ error: "Customer contact details could not be updated. Please try again." });
  }
});

router.patch("/customers/:id/status", async (req: AuthRequest, res) => {
  const parsed = z.object({ status: z.enum(["active", "suspended"]), reason: z.string().trim().min(5).max(300) }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose a valid status and provide a reason of at least 5 characters." }); return; }
  const customerId = z.string().uuid().safeParse(req.params.id);
  if (!customerId.success || customerId.data === req.userId) { res.status(404).json({ error: "Customer cannot be changed." }); return; }
  try {
    const outcome = await inTransaction(async client => {
      const actor = await client.query(
        "SELECT role FROM users WHERE id=$1 AND account_status='active' FOR SHARE",
        [req.userId]
      );
      if (actor.rows[0]?.role !== "super_admin") return { kind: "forbidden" as const };
      const target = await client.query(
        "SELECT id,role,account_status FROM users WHERE id=$1 FOR UPDATE",
        [customerId.data]
      );
      if (!target.rowCount || target.rows[0].role !== "customer") return { kind: "not_found" as const };
      await client.query("UPDATE users SET account_status=$1 WHERE id=$2", [parsed.data.status, customerId.data]);
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,$2,$3,$4,$5)",
        [req.userId, parsed.data.status === "suspended" ? "customer_suspended" : "customer_reactivated",
          customerId.data, parsed.data.reason, JSON.stringify({ previousStatus: target.rows[0].account_status ?? null, status: parsed.data.status })]
      );
      return { kind: "updated" as const };
    });
    if (outcome.kind === "forbidden") {
      res.status(403).json({ error: "Super Admin access is required to suspend or reactivate customers." }); return;
    }
    if (outcome.kind === "not_found") { res.status(404).json({ error: "Customer cannot be changed." }); return; }
    res.json({ success: true, status: parsed.data.status });
  } catch {
    res.status(503).json({ error: "Customer status could not be updated. Please try again." });
  }
});

router.get("/transactions", async (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  const status = String(req.query.status ?? "").trim().slice(0, 30);
  const page = Math.max(1, Math.min(100000, Number.parseInt(String(req.query.page ?? "1"), 10) || 1));
  const limit = Math.max(1, Math.min(50, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
  const values = [q, status];
  const where = "u.role='customer' AND ($1='' OR p.reference ILIKE '%'||$1||'%' OR u.full_name ILIKE '%'||$1||'%' OR u.email ILIKE '%'||$1||'%') AND ($2='' OR p.status=$2)";
  const [count, result] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS total FROM payments p JOIN users u ON u.id=p.user_id WHERE " + where, values),
    pool.query("SELECT p.reference,p.amount_kobo,p.currency,p.status,p.created_at,u.full_name,u.email FROM payments p JOIN users u ON u.id=p.user_id WHERE " + where + " ORDER BY p.created_at DESC LIMIT $3 OFFSET $4", [...values, limit, (page - 1) * limit])
  ]);
  const total = count.rows[0].total;
  res.json({ transactions: result.rows, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

router.get("/kyc/:id/document", async (req: AuthRequest, res) => {
  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) { res.status(404).json({ error: "KYC document not found." }); return; }
  try {
    const result = await pool.query(
      "SELECT document_ciphertext,document_nonce,document_auth_tag,document_mime_type,user_id FROM kyc_submissions WHERE id=$1",
      [parsedId.data]
    );
    const row = result.rows[0];
    if (!row?.document_ciphertext || !row.document_nonce || !row.document_auth_tag) {
      res.status(404).json({ error: "KYC document not found." }); return;
    }
    const document = decryptKycDocument(row.document_ciphertext, row.document_nonce, row.document_auth_tag);
    const extension = ({ "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as Record<string, string>)[row.document_mime_type] ?? "bin";
    await audit(req.userId!, "kyc_document_accessed", row.user_id, "Authorized administrator accessed a KYC document", { submissionId: parsedId.data });
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Disposition", "attachment; filename=kyc-document." + extension);
    res.type(row.document_mime_type).send(document);
  } catch {
    res.status(503).json({ error: "The KYC document could not be retrieved securely." });
  }
});

router.get("/kyc", async (req, res) => {
  const q = String(req.query.q ?? "").trim().slice(0, 100);
  const requestedStatus = String(req.query.status ?? "").trim();
  const status = ["pending", "approved", "rejected", "not_submitted"].includes(requestedStatus) ? requestedStatus : "";
  const page = Math.max(1, Math.min(100000, Number.parseInt(String(req.query.page ?? "1"), 10) || 1));
  const limit = Math.max(1, Math.min(50, Number.parseInt(String(req.query.limit ?? "25"), 10) || 25));
  const values = [q, status];
  const where = "u.role='customer' AND ($1='' OR u.full_name ILIKE '%'||$1||'%' OR u.email ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%') AND ($2='' OR ($2='not_submitted' AND k.id IS NULL) OR k.status=$2)";
  const latestKyc = "LEFT JOIN LATERAL (SELECT id,document_type,status,submitted_at,reviewed_at FROM kyc_submissions WHERE user_id=u.id ORDER BY submitted_at DESC LIMIT 1) k ON TRUE";
  const [count, result] = await Promise.all([
    pool.query("SELECT COUNT(*)::int AS total FROM users u " + latestKyc + " WHERE " + where, values),
    pool.query("SELECT u.id AS user_id,u.full_name,u.email,u.phone,k.id,k.document_type,COALESCE(k.status,'not_submitted') AS status,k.submitted_at,k.reviewed_at FROM users u " + latestKyc + " WHERE " + where + " ORDER BY CASE WHEN k.status='pending' THEN 0 WHEN k.id IS NULL THEN 1 ELSE 2 END,u.created_at DESC LIMIT $3 OFFSET $4", [...values, limit, (page - 1) * limit])
  ]);
  const total = count.rows[0].total;
  res.json({ submissions: result.rows, pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) } });
});

router.get("/kyc/:id/history", async (req, res) => {
  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) { res.status(404).json({ error: "KYC submission not found." }); return; }
  try {
    const result = await pool.query(
      "SELECT a.action,a.reason,a.created_at,u.full_name AS administrator FROM admin_audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id WHERE a.metadata->>'submissionId'=$1 AND a.action IN ('kyc_approved','kyc_rejected') ORDER BY a.created_at DESC LIMIT 50",
      [parsedId.data]
    );
    res.json({ history: result.rows });
  } catch {
    res.status(503).json({ error: "KYC review history is temporarily unavailable." });
  }
});

router.patch("/kyc/:id", async (req: AuthRequest, res) => {
  const parsed = z.object({ status: z.enum(["approved", "rejected"]), reason: z.string().trim().min(5).max(300) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "A decision and review reason are required." }); return; }
  const parsedId = z.string().uuid().safeParse(req.params.id);
  if (!parsedId.success) { res.status(404).json({ error: "Pending KYC submission not found." }); return; }
  try {
    const outcome = await inTransaction(async client => {
      const updated = await client.query(
        "UPDATE kyc_submissions SET status=$1,reviewed_by=$2,reviewed_at=NOW(),review_note=$3 WHERE id=$4 AND status='pending' RETURNING user_id",
        [parsed.data.status, req.userId, parsed.data.reason, parsedId.data]
      );
      if (!updated.rowCount) return false;
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,$2,$3,$4,$5)",
        [req.userId, "kyc_" + parsed.data.status, updated.rows[0].user_id, parsed.data.reason, JSON.stringify({ submissionId: parsedId.data })]
      );
      await client.query(
        "INSERT INTO customer_notifications(user_id,event_key,category,title,message,reference) VALUES($1,$2,'kyc',$3,$4,$5) ON CONFLICT(user_id,event_key) DO NOTHING",
        [updated.rows[0].user_id, "kyc:" + parsedId.data + ":" + parsed.data.status,
          parsed.data.status === "approved" ? "Identity verification approved" : "Identity verification needs attention",
          parsed.data.status === "approved"
            ? "Your submitted document has been approved. Your account verification status has been updated."
            : "Your submitted document was not approved. Reviewer feedback: " + parsed.data.reason,
          parsedId.data]
      );
      return true;
    });
    if (!outcome) { res.status(404).json({ error: "Pending KYC submission not found." }); return; }
    res.json({ success: true });
  } catch {
    res.status(503).json({ error: "KYC decision could not be saved. Please try again." });
  }
});

router.get("/support", async (_req, res) => {
  const [settings, faqs] = await Promise.all([
    pool.query("SELECT value FROM app_settings WHERE key='support'"),
    pool.query("SELECT id,question,answer,position FROM faqs ORDER BY position,id")
  ]);
  res.json({ support: settings.rows[0]?.value ?? {}, faqs: faqs.rows });
});

router.put("/support", async (req: AuthRequest, res) => {
  const parsed = z.object({ email: z.string().email().max(254), phone: z.string().max(40), address: z.string().max(300) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter valid support contact details." }); return; }
  await pool.query("INSERT INTO app_settings(key,value,updated_by) VALUES('support',$1,$2) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value,updated_by=EXCLUDED.updated_by,updated_at=NOW()",
    [JSON.stringify(parsed.data), req.userId]);
  await audit(req.userId!, "support_settings_updated", null, "Support contact settings changed");
  res.json({ success: true });
});

router.post("/faqs", async (req: AuthRequest, res) => {
  const parsed = z.object({ question: z.string().trim().min(5).max(300), answer: z.string().trim().min(5).max(3000), position: z.number().int().min(0).max(1000).default(0) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a question and answer." }); return; }
  const result = await pool.query("INSERT INTO faqs(question,answer,position,updated_by) VALUES($1,$2,$3,$4) RETURNING id,question,answer,position",
    [parsed.data.question, parsed.data.answer, parsed.data.position, req.userId]);
  await audit(req.userId!, "faq_created", null, "FAQ added");
  res.status(201).json({ faq: result.rows[0] });
});

router.delete("/faqs/:id", async (req: AuthRequest, res) => {
  const result = await pool.query("DELETE FROM faqs WHERE id=$1 RETURNING id", [req.params.id]);
  if (!result.rowCount) { res.status(404).json({ error: "FAQ not found." }); return; }
  await audit(req.userId!, "faq_deleted", null, "FAQ removed", { faqId: req.params.id });
  res.sendStatus(204);
});

router.get("/audit", superAdminOnly, async (_req, res) => {
  const result = await pool.query(
    "SELECT a.action,a.reason,a.metadata,a.created_at,u.full_name AS administrator,t.email AS target_email FROM admin_audit_logs a LEFT JOIN users u ON u.id=a.actor_user_id LEFT JOIN users t ON t.id=a.target_user_id ORDER BY a.created_at DESC LIMIT 200"
  );
  res.json({ entries: result.rows });
});

export default router;
