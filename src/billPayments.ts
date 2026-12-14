import { Router } from "express";
import { requireAuth } from "./auth";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { monnifyBillsGet, monnifyBillsPost } from "./monnifyBills";

export const BILL_PAYMENT_CATEGORIES = [
  { id: "airtime", title: "Airtime", description: "Top up supported Nigerian mobile networks." },
  { id: "data", title: "Mobile data", description: "Purchase data bundles for supported networks." },
  { id: "electricity", title: "Electricity", description: "Pay electricity bills and purchase tokens." },
  { id: "tv", title: "TV subscription", description: "Renew supported cable and satellite TV plans." }
] as const;

export function billPaymentReadiness(env: NodeJS.ProcessEnv = process.env) {
  const monnifyCredentialsPresent = Boolean(env.MONNIFY_API_KEY && env.MONNIFY_SECRET_KEY);
  // Bills Payment is a separately activated Monnify product. Credentials alone
  // do not prove activation, and the financial-partner production gate remains closed.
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
    categories: BILL_PAYMENT_CATEGORIES,
    catalogueAvailable: false,
    providerCredentialsPresent: monnifyCredentialsPresent,
    providerActivationConfirmed,
    financialPartnerApproved,
    liveVendingEnabled,
    blockers,
    nextStep: providerActivationConfirmed
      ? "Test the sandbox catalogue and customer validation; live vending remains disabled pending licensed partner and ledger certification."
      : "Monnify activation was confirmed by email; verify sandbox credentials and configure the activation flag before testing.",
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
    res.json({ provider: "monnify_sandbox", categories });
  } catch {
    res.status(502).json({ error: "Monnify biller catalogue is temporarily unavailable." });
  }
});

router.get("/bill-payments/billers", async (req, res) => {
  const parsed = z.object({ categoryCode: z.string().trim().min(1).max(80).optional(), page: z.coerce.number().int().min(0).max(100).default(0), size: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Invalid biller search." }); return; }
  const query = new URLSearchParams({ page: String(parsed.data.page), size: String(parsed.data.size) });
  if (parsed.data.categoryCode) query.set("category_code", parsed.data.categoryCode);
  try {
    const billers = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/billers?" + query.toString());
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify_sandbox", billers });
  } catch {
    res.status(502).json({ error: "Monnify biller catalogue is temporarily unavailable." });
  }
});

router.get("/bill-payments/products", async (req, res) => {
  const parsed = z.object({ billerCode: z.string().trim().min(1).max(80), page: z.coerce.number().int().min(0).max(100).default(0), size: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "A valid biller code is required." }); return; }
  const query = new URLSearchParams({ biller_code: parsed.data.billerCode, page: String(parsed.data.page), size: String(parsed.data.size) });
  try {
    const products = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-products?" + query.toString());
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify_sandbox", products });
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
    res.json({ provider: "monnify_sandbox", validation });
  } catch {
    res.status(502).json({ error: "Customer validation is temporarily unavailable. Check the details and try again." });
  }
});

// Deliberately no quote, debit, or vend endpoint until provider activation,
// licensed custody/settlement arrangements, and end-to-end certification exist.

export default router;
