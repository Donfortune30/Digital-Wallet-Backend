import "dotenv/config";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import bcrypt from "bcryptjs";
import crypto from "node:crypto";
import { pool, inTransaction } from "./db";
import { AuthRequest, requireAuth, signToken } from "./auth";
import { initializePaystack, validWebhookSignature, verifyPaystack } from "./paystack";
import { serializePaymentTransaction } from "./transactions";
import { buildDepositJournalEntries } from "./ledger";
import adminRouter from "./admin";
import adminVerificationRouter from "./adminVerification";
import customerRouter from "./customer";
import bankAccountsRouter from "./bankAccounts";

const app = express();
// Render terminates TLS and forwards requests through one trusted proxy.
app.set("trust proxy", 1);
app.disable("x-powered-by");
app.use(helmet());
const origins = (process.env.CORS_ORIGINS ?? "").split(",").map(v => v.trim()).filter(Boolean);
app.use(cors({ origin: origins.length ? origins : false }));
app.use("/v1", rateLimit({ windowMs: 60_000, limit: 100, standardHeaders: true, legacyHeaders: false }));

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
app.use("/v1/admin", adminRouter);

const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().email().max(254).transform(v => v.toLowerCase()),
  phone: z.string().regex(/^0[789][01]\d{8}$/),
  password: z.string().min(10).max(72)
});
app.post("/v1/auth/register", rateLimit({ windowMs: 15 * 60_000, limit: 5 }), async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid registration details." }); return; }
  try {
    const passwordHash = await bcrypt.hash(parsed.data.password, 12);
    const result = await pool.query(
      "INSERT INTO users (full_name,email,phone,password_hash) VALUES ($1,$2,$3,$4) RETURNING id,email,full_name",
      [parsed.data.fullName, parsed.data.email, parsed.data.phone, passwordHash]
    );
    res.status(201).json({ token: signToken(result.rows[0].id), user: result.rows[0] });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") { res.status(409).json({ error: "Email or phone number already registered." }); return; }
    console.error("Registration failed:", error instanceof Error ? error.message : "unknown");
    res.status(500).json({ error: "Registration could not be completed." });
  }
});

const loginSchema = z.object({ identifier: z.string().trim().min(3).max(254), password: z.string().min(1).max(72) });
app.post("/v1/auth/login", rateLimit({ windowMs: 15 * 60_000, limit: 10 }), async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid login details." }); return; }
  const result = await pool.query("SELECT id,email,full_name,password_hash FROM users WHERE email=$1 OR phone=$1 LIMIT 1", [parsed.data.identifier.toLowerCase()]);
  const user = result.rows[0];
  if (!user || !(await bcrypt.compare(parsed.data.password, user.password_hash))) { res.status(401).json({ error: "Incorrect login details." }); return; }
  res.json({ token: signToken(user.id), user: { id: user.id, email: user.email, full_name: user.full_name } });
});

app.get("/v1/wallet", requireAuth, async (req: AuthRequest, res) => {
  const result = await pool.query("SELECT currency,balance_kobo FROM wallets WHERE user_id=$1", [req.userId]);
  if (!result.rowCount) { res.status(404).json({ error: "Wallet not found." }); return; }
  res.json({ currency: result.rows[0].currency, balanceKobo: result.rows[0].balance_kobo });
});

app.get("/v1/transactions", requireAuth, async (req: AuthRequest, res) => {
  const parsed = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Transaction limit must be between 1 and 100." }); return; }
  const result = await pool.query(
    "SELECT reference,amount_kobo,currency,status,created_at FROM payments WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2",
    [req.userId, parsed.data.limit]
  );
  res.json({ transactions: result.rows.map(serializePaymentTransaction) });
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

async function creditVerifiedPayment(payment: { reference: string; amount: number; currency: string; status: string }): Promise<void> {
  if (payment.status !== "success" || payment.currency !== "NGN" || !Number.isSafeInteger(payment.amount) || payment.amount <= 0) return;
  await inTransaction(async client => {
    const result = await client.query("SELECT user_id,amount_kobo,status FROM payments WHERE reference=$1 FOR UPDATE", [payment.reference]);
    if (!result.rowCount) return;
    const row = result.rows[0];
    if (row.status === "success") return;
    if (Number(row.amount_kobo) !== payment.amount) throw new Error("Verified amount mismatch.");
    const accounts = await client.query(
      "SELECT id,account_code FROM ledger_accounts WHERE currency='NGN' AND (user_id=$1 OR account_code='paystack_clearing_ngn') FOR UPDATE",
      [row.user_id]
    );
    const walletAccount = accounts.rows.find((account: { account_code: string }) => account.account_code === `customer_wallet:${row.user_id}`);
    const clearingAccount = accounts.rows.find((account: { account_code: string }) => account.account_code === "paystack_clearing_ngn");
    if (!walletAccount || !clearingAccount) throw new Error("Required ledger accounts are unavailable.");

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

    await client.query("UPDATE payments SET status='success',verified_at=NOW() WHERE reference=$1", [payment.reference]);
    await client.query("UPDATE wallets SET balance_kobo=balance_kobo+$1 WHERE user_id=$2", [payment.amount, row.user_id]);
    await client.query("INSERT INTO wallet_ledger(user_id,reference,entry_type,amount_kobo) VALUES($1,$2,'deposit',$3) ON CONFLICT(reference) DO NOTHING",
      [row.user_id, payment.reference, payment.amount]);
  });
}

app.use("/v1", bankAccountsRouter);
app.use("/v1", customerRouter);

app.use((_req, res) => res.status(404).json({ error: "Route not found." }));
app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("Unhandled request error:", err instanceof Error ? err.message : "unknown");
  res.status(500).json({ error: "An unexpected error occurred." });
});

const port = Number(process.env.PORT ?? 10000);
if (require.main === module) app.listen(port, "0.0.0.0", () => console.log(`Digital Wallet API listening on ${port}`));
export { app };
