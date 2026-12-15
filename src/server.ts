import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool } from "./db";
import { AuthRequest, requireAuth, createCustomerSession } from "./auth";
import { initializePaystack, validWebhookSignature, verifyPaystack } from "./paystack";
import { serializePaymentTransaction, parsePaymentTransactionHistoryQuery } from "./transactions";
import { startDepositReconciliation } from "./depositReconciliation";
import { creditVerifiedPayment } from "./depositCredits";
import adminRouter from "./admin";
import adminPasskeysRouter from "./adminPasskeys";
import adminVerificationRouter from "./adminVerification";
import customerRouter from "./customer";
import bankAccountsRouter from "./bankAccounts";
import beneficiariesRouter from "./beneficiaries";
import transactionPinRouter from "./transactionPin";
import sessionsRouter from "./sessions";
import notificationsRouter from "./notifications";
import billPaymentsRouter from "./billPayments";
import { startBillPaymentReconciliation } from "./billPaymentReconciliation";
import publicSupportRouter from "./publicSupport";

const app = express();
// Render terminates TLS and forwards requests through one trusted proxy.
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet());
const origins = (process.env.CORS_ORIGINS ?? "").split(",").map(v => v.trim()).filter(Boolean);
app.use(cors({ origin: origins.length ? origins : false }));
app.use("/v1", rateLimit({ windowMs: 60_000, limit: 100, standardHeaders: true, legacyHeaders: false }));

// Wallet, identity, session, KYC, and admin API responses must never be cached by
// browsers, Android HTTP caches, reverse proxies, or shared intermediary caches.
app.use("/v1", (_req, res, next) => {
  res.setHeader("Cache-Control", "private, no-store, no-cache, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

// Keep Paystack's raw bytes intact for signature verification.
app.post("/v1/webhooks/paystack", express.raw({ type: "application/json", limit: "256kb" }), async (req, res) => {
  if (!Buffer.isBuffer(req.body) || !validWebhookSignature(req.body, req.header("paystack-signature") ?? req.header("x-paystack-signature"))) {
    res.status(401).json({ error: "Invalid webhook signature." }); return;
  }
  try {
    const event = JSON.parse(req.body.toString("utf8")) as { event?: string; data?: { reference?: string } };
    if (event.event === "charge.success" && event.data?.reference) {
      // Do not trust the webhook payload alone. Verify the reference with Paystack.
      const verified = await verifyPaystack(event.data.reference);
      if (verified.status === "success") await creditVerifiedPayment(verified);
    }
    res.sendStatus(200);
  } catch (error) {
    console.error("Paystack webhook processing failed:", error instanceof Error ? error.message : "unknown");
    res.sendStatus(500);
  }
});

app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => res.json({ status: "ok", service: "digital-wallet-api" }));
app.use("/v1/admin/email-verification", adminVerificationRouter);
// Mount passkey routes before the admin router's global auth guard so passwordless
// sign-in endpoints remain reachable; enrollment routes enforce admin auth themselves.
app.use("/v1/admin/passkeys", adminPasskeysRouter);
app.use("/v1/admin", adminRouter);
app.use("/v1/support", publicSupportRouter);

const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254).transform(v => v.toLowerCase()),
  phone: z.string().regex(/^0[789][01]\d{8}$/),
  password: z.string().min(10).max(72),
  deviceName: z.string().trim().min(1).max(120).default("Android device")
});
app.post("/v1/auth/register", rateLimit({ windowMs: 15 * 60_000, limit: 5 }), async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid registration details." }); return; }
  try {
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const result = await pool.query(
      "INSERT INTO users (full_name,email,phone,password_hash) VALUES ($1,$2,$3,$4) RETURNING id,email,full_name,session_version",
      [parsed.data.fullName, parsed.data.email, parsed.data.phone, passwordHash]
    );
    const token = await createCustomerSession(result.rows[0].id, Number(result.rows[0].session_version ?? 0), parsed.data.deviceName);
    res.status(201).json({ token, user: result.rows[0] });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") { res.status(409).json({ error: "Email or phone number already registered." }); return; }
    console.error("Registration failed:", error instanceof Error ? error.message : "unknown");
    res.status(500).json({ error: "Registration could not be completed." });
  }
});

const loginSchema = z.object({ identifier: z.string().trim().min(3).max(254), password: z.string().min(1).max(72), deviceName: z.string().trim().min(1).max(120).default("Android device") });
app.post("/v1/auth/login", rateLimit({ windowMs: 15 * 60_000, limit: 10 }), async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid login details." }); return; }
  const result = await pool.query("SELECT id,email,full_name,password_hash,session_version FROM users WHERE email=$1 OR phone=$1 LIMIT 1", [parsed.data.identifier.toLowerCase()]);
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) { res.status(401).json({ error: "Incorrect login details." }); return; }
  const token = await createCustomerSession(user.id, Number(user.session_version ?? 0), parsed.data.deviceName);
  res.json({ token, user: { id: user.id, email: user.email, full_name: user.full_name } });
});

app.get("/v1/wallet", requireAuth, async (req: AuthRequest, res) => {
  const result = await pool.query("SELECT currency,balance_kobo FROM wallets WHERE user_id=$1", [req.userId]);
  if (!result.rowCount) { res.status(404).json({ error: "Wallet not found." }); return; }
  res.json({ currency: result.rows[0].currency, balanceKobo: result.rows[0].balance_kobo });
});

app.get("/v1/transactions", requireAuth, async (req: AuthRequest, res) => {
  const parsed = parsePaymentTransactionHistoryQuery(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: "Transaction history pagination is invalid. Limit must be 1–100 and offset 0–10000." });
    return;
  }
  const result = await pool.query(
    "SELECT reference,amount_kobo,currency,status,created_at FROM payments WHERE user_id=$1 ORDER BY created_at DESC,reference DESC LIMIT $2 OFFSET $3",
    [req.userId, parsed.data.limit, parsed.data.offset]
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.json({
    transactions: result.rows.map(serializePaymentTransaction),
    pagination: {
      limit: parsed.data.limit,
      offset: parsed.data.offset,
      returned: result.rowCount ?? result.rows.length,
      hasMore: result.rows.length === parsed.data.limit
    }
  });
});

app.post("/v1/payments/paystack/initialize", requireAuth, async (req: AuthRequest, res) => {
  const parsed = z.object({ amountKobo: z.number().int().min(10000).max(5_000_000_000) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Amount must be between ₦100 and ₦50,000,000." }); return; }
  const user = await pool.query("SELECT email FROM users WHERE id=$1", [req.userId]);
  if (!user.rowCount) { res.status(401).json({ error: "Account not found." }); return; }
  const reference = `dw_${crypto.randomUUID().replaceAll("-", "")}`;
  await pool.query("INSERT INTO payments(reference,user_id,amount_kobo,currency,status) VALUES($1,$2,$3,'NGN','pending')",
    [reference, req.userId, parsed.data.amountKobo]);
  try {
    const checkout = await initializePaystack(user.rows[0].email, parsed.data.amountKobo, reference);
    res.status(201).json({ reference, authorizationUrl: checkout.authorization_url });
  } catch {
    await pool.query("UPDATE payments SET status='initialization_failed' WHERE reference=$1", [reference]);
    res.status(502).json({ error: "Payment provider is temporarily unavailable." });
  }
});

app.post("/v1/payments/paystack/verify", requireAuth, async (req: AuthRequest, res) => {
  const parsed = z.object({ reference: z.string().regex(/^dw_[a-f0-9]{32}$/) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid payment reference." }); return; }
  const owned = await pool.query("SELECT reference FROM payments WHERE reference=$1 AND user_id=$2", [parsed.data.reference, req.userId]);
  if (!owned.rowCount) { res.status(404).json({ error: "Payment not found." }); return; }
  try {
    const verified = await verifyPaystack(parsed.data.reference);
    if (verified.status === "success") await creditVerifiedPayment(verified);
    const state = await pool.query("SELECT status FROM payments WHERE reference=$1", [parsed.data.reference]);
    res.json({ reference: parsed.data.reference, status: state.rows[0].status });
  } catch {
    res.status(502).json({ error: "Payment verification is temporarily unavailable." });
  }
});

app.use("/v1", bankAccountsRouter);
app.use("/v1", beneficiariesRouter);
app.use("/v1", transactionPinRouter);
app.use("/v1", sessionsRouter);
app.use("/v1", notificationsRouter);
app.use("/v1", billPaymentsRouter);
app.use("/v1", customerRouter);

app.use((_req, res) => res.status(404).json({ error: "Route not found." }));
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const status = typeof err === "object" && err !== null && "status" in err &&
    typeof (err as { status?: unknown }).status === "number"
    ? (err as { status: number }).status : 500;
  if (status === 413) {
    res.status(413).json({ error: "The uploaded profile photo exceeds the 2 MB limit." }); return;
  }
  if (status === 400) {
    res.status(400).json({ error: "The uploaded request could not be read." }); return;
  }
  console.error("Unhandled request error:", err instanceof Error ? err.message : "unknown");
  res.status(500).json({ error: "An unexpected error occurred." });
});

const port = Number(process.env.PORT ?? 10000);
if (require.main === module) {
  app.listen(port, "0.0.0.0", () => console.log(`Digital Wallet API listening on ${port}`));
  startDepositReconciliation();
  startBillPaymentReconciliation();
}
export { app };
