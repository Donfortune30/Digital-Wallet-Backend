import { Router } from "express";
import { AuthRequest, requireAuth } from "./auth";
import { pool, inTransaction } from "./db";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { monnifyBillsGet, monnifyBillsPost, monnifyBillsRequery, getMonnifyBillsEnvironment, hasMonnifyBillsCredentials } from "./monnifyBills";
import { BillPaymentState, assertBillPaymentTransition } from "./billPaymentLifecycle";

export const BILL_PAYMENT_CATEGORIES = [
  { id: "airtime", title: "Airtime", description: "Top up supported Nigerian mobile networks." },
  { id: "data", title: "Mobile data", description: "Purchase data bundles for supported networks." },
  { id: "electricity", title: "Electricity", description: "Pay electricity bills and purchase tokens." },
  { id: "tv", title: "TV subscription", description: "Renew supported cable and satellite TV plans." },
  { id: "education", title: "Education & e-pins", description: "Purchase supported examination and education PINs." }
] as const;

export function buildBillersQuery(categoryCode: string | undefined, page: number, size: number): string {
  const query = new URLSearchParams({ page: String(page), size: String(size) });
  if (categoryCode) query.set("category_code", categoryCode);
  return query.toString();
}

export function buildBillProductsQuery(billerCode: string, page: number, size: number): string {
  return new URLSearchParams({ biller_code: billerCode, page: String(page), size: String(size) }).toString();
}

export function billPaymentReadiness(env: NodeJS.ProcessEnv = process.env) {
  const monnifyCredentialsPresent = hasMonnifyBillsCredentials(env);
  const providerActivationConfirmed = env.MONNIFY_BILLS_PAYMENT_ACTIVATED === "true";
  const financialPartnerApproved = false;
  const liveVendingEnabled = false;
  const blockers = [
    ...(!providerActivationConfirmed ? ["monnify_bills_activation_confirmation"] : []),
    ...(!financialPartnerApproved ? ["licensed_financial_partner_approval"] : []),
    "end_to_end_provider_and_ledger_certification"
  ];
  return {
    provider: "monnify",
    environment: getMonnifyBillsEnvironment(env),
    categories: BILL_PAYMENT_CATEGORIES,
    catalogueAvailable: false,
    providerCredentialsPresent: monnifyCredentialsPresent,
    providerActivationConfirmed,
    financialPartnerApproved,
    liveVendingEnabled,
    blockers,
    nextStep: providerActivationConfirmed
      ? "Verify the Bills Payment credentials and test catalogue and customer validation; live vending remains disabled pending partner and ledger certification."
      : "Monnify activation was confirmed by email; configure the activation flag and verify Bills Payment credentials.",
    status: "preparation",
    message: "Bill payments are being prepared. Live purchases are not yet available."
  };
}

const router = Router();
router.use(requireAuth);
router.use("/bill-payments", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }));

router.get("/bill-payments/readiness", (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.json(billPaymentReadiness());
});

router.get("/bill-payments/categories", async (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  try {
    const categories = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-categories?page=0&size=100");
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), categories });
  } catch {
    res.status(502).json({ error: "Monnify biller catalogue is temporarily unavailable." });
  }
});

router.get("/bill-payments/billers", async (req, res) => {
  const parsed = z.object({ categoryCode: z.string().trim().min(1).max(80).optional(), page: z.coerce.number().int().min(0).max(100).default(0), size: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid biller search." }); return; }
  const query = buildBillersQuery(parsed.data.categoryCode, parsed.data.page, parsed.data.size);
  try {
    const billers = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/billers?" + query);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), billers });
  } catch {
    res.status(502).json({ error: "Monnify biller catalogue is temporarily unavailable." });
  }
});

router.get("/bill-payments/products", async (req, res) => {
  const parsed = z.object({ billerCode: z.string().trim().min(1).max(80), page: z.coerce.number().int().min(0).max(100).default(0), size: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "A valid biller code is required." }); return; }
  const query = buildBillProductsQuery(parsed.data.billerCode, parsed.data.page, parsed.data.size);
  try {
    const products = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-products?" + query);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), products });
  } catch {
    res.status(502).json({ error: "Monnify products are temporarily unavailable." });
  }
});

router.post("/bill-payments/validate-customer", async (req, res) => {
  const parsed = z.object({ productCode: z.string().trim().min(1).max(100), customerId: z.string().trim().min(3).max(80) }).safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Enter a valid product and customer identifier." }); return; }
  try {
    const validation = await monnifyBillsPost<unknown>("/v1/vas/bills-payment/validate-customer", parsed.data);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), validation });
  } catch {
    res.status(502).json({ error: "Customer validation is temporarily unavailable. Check the details and try again." });
  }
});

router.get("/bill-payments/transactions", async (req: AuthRequest, res) => {
  if (!req.userId) { res.status(401).json({ error: "Sign in to view bill-payment history." }); return; }
  const parsed = z.object({
    limit: z.coerce.number().int().min(1).max(50).default(20),
    offset: z.coerce.number().int().min(0).max(10_000).default(0)
  }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid transaction-history request." }); return; }
  try {
    const result = await pool.query(
      "SELECT id,product_code,amount_kobo,currency,status,created_at,updated_at,completed_at " +
      "FROM bill_payment_transactions WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2 OFFSET $3",
      [req.userId, parsed.data.limit, parsed.data.offset]
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
      transactions: result.rows.map(row => ({
        id: row.id,
        productCode: row.product_code,
        amountKobo: String(row.amount_kobo),
        currency: row.currency,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        completedAt: row.completed_at
      })),
      limit: parsed.data.limit,
      offset: parsed.data.offset
    });
  } catch {
    res.status(500).json({ error: "Bill-payment history is temporarily unavailable." });
  }
});

router.post("/bill-payments/transactions/:transactionId/requery", async (req: AuthRequest, res) => {
  const parsed = z.string().uuid().safeParse(req.params.transactionId);
  if (!parsed.success || !req.userId) { res.status(400).json({ error: "Invalid transaction reference." }); return; }
  try {
    const found = await pool.query(
      "SELECT id,status,provider_reference FROM bill_payment_transactions WHERE id=$1 AND user_id=$2 AND provider='monnify'",
      [parsed.data, req.userId]
    );
    if (!found.rowCount) { res.status(404).json({ error: "Bill payment transaction not found." }); return; }
    const row = found.rows[0] as { id: string; status: BillPaymentState; provider_reference: string | null };
    if (row.status === "succeeded" || row.status === "failed" || row.status === "reversed") {
      res.json({ transactionId: row.id, status: row.status, final: true }); return;
    }
    if (!row.provider_reference || (row.status !== "submitted" && row.status !== "pending")) {
      res.status(409).json({ error: "This transaction has no submitted provider reference to requery.", status: row.status }); return;
    }
    const providerStatus = await monnifyBillsRequery(row.provider_reference);
    const next: BillPaymentState = providerStatus === "SUCCESS" ? "succeeded"
      : providerStatus === "FAILED" ? "failed" : "pending";
    const updated = await inTransaction(async client => {
      const locked = await client.query(
        "SELECT id,status FROM bill_payment_transactions WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [row.id, req.userId]
      );
      if (!locked.rowCount) throw new Error("BILL_PAYMENT_NOT_FOUND");
      const current = locked.rows[0].status as BillPaymentState;
      if (current !== next) {
        assertBillPaymentTransition(current, next);
        await client.query("UPDATE bill_payment_transactions SET status=$2,provider_response_code=$3 WHERE id=$1",
          [row.id, next, providerStatus]);
      }
      await client.query(
        "INSERT INTO bill_payment_transaction_events(transaction_id,event_type,from_status,to_status,provider_reference,metadata) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [row.id, "provider_requery", current, next, row.provider_reference, JSON.stringify({ providerStatus })]
      );
      return next;
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ transactionId: row.id, status: updated, final: updated === "succeeded" || updated === "failed" });
  } catch (error) {
    if (error instanceof Error && error.message === "BILL_PAYMENT_INVALID_STATE_TRANSITION") {
      res.status(409).json({ error: "Transaction status changed. Refresh and check the latest status." }); return;
    }
    res.status(502).json({ error: "Provider status could not be confirmed. The transaction remains pending; do not submit it again." });
  }
});

// No vend endpoint is exposed until partner and ledger certification.
export default router;
