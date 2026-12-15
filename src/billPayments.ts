import { Router } from "express";
import { AuthRequest, requireAuth } from "./auth";
import { pool, inTransaction } from "./db";
import { z } from "zod";
import rateLimit from "express-rate-limit";
import { monnifyBillsGet, monnifyBillsPost, monnifyBillsRequery, getMonnifyBillsEnvironment, hasMonnifyBillsCredentials } from "./monnifyBills";
import { BillPaymentState, assertBillPaymentTransition } from "./billPaymentLifecycle";
import { fingerprintCustomerReference } from "./billPaymentLifecycle";
import { createHash } from "node:crypto";
import { extractMonnifyValidationReference, monnifyRequiresValidationReference } from "./billPaymentIntents";
import { catalogueCode, catalogueName, classifyBillService, extractCatalogueItems } from "./billServiceCatalog";
import { billAmountMatchesPricing, resolveBillProductPricing } from "./billProductPricing";
import { verifyTransactionPinForBillPayment } from "./transactionPin";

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
  const environment = getMonnifyBillsEnvironment(env);
  const hasStandardAccountCredentials = Boolean(env.MONNIFY_API_KEY && env.MONNIFY_SECRET_KEY);
  const hasLegacyBillsCredentials = Boolean(env.MONNIFY_BILLS_API_KEY && env.MONNIFY_BILLS_SECRET_KEY);
  const credentialsSource = hasStandardAccountCredentials ? "standard_account"
    : hasLegacyBillsCredentials ? "legacy_bills_fallback" : "missing";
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
    environment,
    credentialsSource,
    configurationNotice: credentialsSource === "missing"
      ? "Standard Monnify account credentials are not configured."
      : environment === "LIVE" && env.MONNIFY_API_KEY?.startsWith("MK_TEST_")
        ? "A sandbox API key cannot be used with the live Monnify endpoint."
        : null,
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

export interface BillPaymentEventRow {
  event_type: string;
  from_status: string | null;
  to_status: string;
  created_at: Date | string;
}

const SAFE_BILL_PAYMENT_EVENT_TYPES = new Set([
  "intent_created",
  "provider_requery",
  "scheduled_provider_requery"
]);
const SAFE_BILL_PAYMENT_STATES = new Set([
  "created", "validated", "submitted", "pending", "succeeded", "failed", "reversed"
]);

export function serializeBillPaymentEvent(row: BillPaymentEventRow) {
  const createdAt = row.created_at instanceof Date
    ? row.created_at.toISOString()
    : new Date(row.created_at).toISOString();
  return {
    eventType: SAFE_BILL_PAYMENT_EVENT_TYPES.has(row.event_type) ? row.event_type : "status_updated",
    fromStatus: row.from_status && SAFE_BILL_PAYMENT_STATES.has(row.from_status) ? row.from_status : null,
    toStatus: SAFE_BILL_PAYMENT_STATES.has(row.to_status) ? row.to_status : "unknown",
    createdAt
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
    const catalogue = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-categories?page=0&size=100");
    const categories = extractCatalogueItems(catalogue, ["categories"]).filter(item =>
      classifyBillService(catalogueCode(item, "category"), catalogueName(item, "category")) !== null
    );
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), categories });
  } catch {
    res.status(502).json({ error: "Monnify biller catalogue is temporarily unavailable." });
  }
});

router.get("/bill-payments/billers", async (req, res) => {
  const parsed = z.object({ categoryCode: z.string().trim().min(1).max(80), page: z.coerce.number().int().min(0).max(100).default(0), size: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Choose a supported bill-payment service." }); return; }
  try {
    const catalogue = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-categories?page=0&size=100");
    const categories = extractCatalogueItems(catalogue, ["categories"]);
    const category = categories.find(item => catalogueCode(item, "category") === parsed.data.categoryCode);
    if (!category || !classifyBillService(catalogueCode(category, "category"), catalogueName(category, "category"))) {
      res.status(400).json({ error: "This category is not an enabled MARKPAY service." }); return;
    }
    const query = buildBillersQuery(parsed.data.categoryCode, parsed.data.page, parsed.data.size);
    const billers = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/billers?" + query);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), billers });
  } catch {
    res.status(502).json({ error: "Monnify biller catalogue is temporarily unavailable." });
  }
});

router.get("/bill-payments/products", async (req, res) => {
  const parsed = z.object({ categoryCode: z.string().trim().min(1).max(80), billerCode: z.string().trim().min(1).max(80), page: z.coerce.number().int().min(0).max(100).default(0), size: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Choose a provider within a supported service." }); return; }
  try {
    const catalogue = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-categories?page=0&size=100");
    const categories = extractCatalogueItems(catalogue, ["categories"]);
    const category = categories.find(item => catalogueCode(item, "category") === parsed.data.categoryCode);
    if (!category || !classifyBillService(catalogueCode(category, "category"), catalogueName(category, "category"))) {
      res.status(400).json({ error: "This category is not an enabled MARKPAY service." }); return;
    }
    const billersPayload = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/billers?" + buildBillersQuery(parsed.data.categoryCode, 0, 100));
    const billers = extractCatalogueItems(billersPayload, ["billers"]);
    if (!billers.some(item => catalogueCode(item, "biller") === parsed.data.billerCode)) {
      res.status(400).json({ error: "This provider does not belong to the selected service." }); return;
    }
    const query = buildBillProductsQuery(parsed.data.billerCode, parsed.data.page, parsed.data.size);
    const products = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-products?" + query);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), products });
  } catch {
    res.status(502).json({ error: "Monnify products are temporarily unavailable." });
  }
});

router.post("/bill-payments/validate-customer", async (req: AuthRequest, res) => {
  const parsed = z.object({
    categoryCode: z.string().trim().min(1).max(80),
    billerCode: z.string().trim().min(1).max(80),
    productCode: z.string().trim().min(1).max(100),
    customerId: z.string().trim().min(3).max(80)
  }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Choose a valid service, provider, product and customer reference." }); return; }
  let validationStage = "category_catalogue";
  try {
    const catalogue = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-categories?page=0&size=100");
    const categories = extractCatalogueItems(catalogue, ["categories"]);
    const category = categories.find(item => catalogueCode(item, "category") === parsed.data.categoryCode);
    if (!category || !classifyBillService(catalogueCode(category, "category"), catalogueName(category, "category"))) {
      res.status(400).json({ error: "This category is not an enabled MARKPAY service." }); return;
    }
    validationStage = "biller_catalogue";
    const billersPayload = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/billers?" + buildBillersQuery(parsed.data.categoryCode, 0, 100));
    const billers = extractCatalogueItems(billersPayload, ["billers"]);
    if (!billers.some(item => catalogueCode(item, "biller") === parsed.data.billerCode)) {
      res.status(400).json({ error: "This provider does not belong to the selected service." }); return;
    }
    validationStage = "product_catalogue";
    const productsPayload = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-products?" + buildBillProductsQuery(parsed.data.billerCode, 0, 100));
    const products = extractCatalogueItems(productsPayload, ["products"]);
    if (!products.some(item => catalogueCode(item, "product") === parsed.data.productCode)) {
      res.status(400).json({ error: "This product does not belong to the selected provider and service." }); return;
    }
    validationStage = "provider_customer_validation";
    const validation = await monnifyBillsPost<unknown>("/v1/vas/bills-payment/validate-customer", {
      productCode: parsed.data.productCode, customerId: parsed.data.customerId
    });
    const validationReference = extractMonnifyValidationReference(validation);
    if (monnifyRequiresValidationReference(validation) && !validationReference) {
      throw new Error("MONNIFY_VALIDATION_REFERENCE_MISSING");
    }
    let validationId: string | null = null;
    if (req.userId) {
      validationStage = "persist_validation";
      const saved = await pool.query(
        "INSERT INTO bill_payment_customer_validations(user_id,category_code,biller_code,product_code,customer_reference_hash,validation_reference) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
        [req.userId, parsed.data.categoryCode, parsed.data.billerCode, parsed.data.productCode,
          fingerprintCustomerReference(parsed.data.customerId), validationReference]
      );
      validationId = saved.rows[0].id as string;
    }
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ provider: "monnify", environment: getMonnifyBillsEnvironment(), validation, validationId, intentAvailable: validationId !== null });
  } catch (error) {
    const rawCode = error instanceof Error ? error.message : "unknown";
    const errorCode = /^[A-Z0-9_:-]{1,100}$/.test(rawCode) ? rawCode : "UNCLASSIFIED_ERROR";
    let environment = "unknown";
    try { environment = getMonnifyBillsEnvironment(); } catch { /* invalid environment is reported as unknown */ }
    console.warn("Bill customer validation failed", { stage: validationStage, environment, errorCode });
    res.status(502).json({ error: "Customer validation could not be completed. Check the service configuration or try again shortly." });
  }
});

router.post("/bill-payments/transactions/intent", async (req: AuthRequest, res) => {
  if (!req.userId) { res.status(401).json({ error: "Sign in to prepare a bill-payment transaction." }); return; }
  const parsed = z.object({
    validationId: z.string().uuid(),
    categoryCode: z.string().trim().min(1).max(80),
    billerCode: z.string().trim().min(1).max(80),
    productCode: z.string().trim().min(1).max(100),
    amountKobo: z.number().int().min(1).max(5_000_000_000),
    transactionPin: z.string().regex(/^\d{4}$/),
    idempotencyKey: z.string().uuid()
  }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "Invalid bill-payment transaction details. Enter your four-digit transaction PIN." }); return; }

  try {
    const productsPayload = await monnifyBillsGet<unknown>("/v1/vas/bills-payment/biller-products?" + buildBillProductsQuery(parsed.data.billerCode, 0, 100));
    const products = extractCatalogueItems(productsPayload, ["products"]);
    const selectedProduct = products.find(item => catalogueCode(item, "product") === parsed.data.productCode);
    if (!selectedProduct) { res.status(400).json({ error: "The selected product is no longer available. Choose it again." }); return; }
    const pricing = resolveBillProductPricing(selectedProduct);
    if (!billAmountMatchesPricing(parsed.data.amountKobo, pricing)) {
      res.status(422).json({ error: pricing.kind === "fixed"
        ? "The amount does not match the provider's fixed product price. Refresh the product and try again."
        : pricing.kind === "variable"
          ? "Enter an amount within the provider's permitted range."
          : "This product does not provide verified pricing limits. Transaction preparation is unavailable." });
      return;
    }
    const pinResult = await verifyTransactionPinForBillPayment(req.userId, parsed.data.transactionPin);
    if (pinResult !== "valid") {
      if (pinResult === "not_set") { res.status(409).json({ error: "Set your four-digit transaction PIN before preparing a purchase." }); return; }
      if (pinResult === "locked") { res.status(423).json({ error: "Transaction PIN is temporarily locked. Try again in 15 minutes." }); return; }
      res.status(401).json({ error: "Incorrect transaction PIN." }); return;
    }
    const result = await inTransaction(async client => {
      // Serialize retries with the same user-scoped idempotency key, including first-use races.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [req.userId + ":" + parsed.data.idempotencyKey]
      );
      const lockedValidation = await client.query(
        "SELECT category_code,biller_code,product_code,customer_reference_hash,validation_reference,expires_at,consumed_by_transaction_id " +
        "FROM bill_payment_customer_validations WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [parsed.data.validationId, req.userId]
      );
      if (!lockedValidation.rowCount) throw new Error("BILL_PAYMENT_VALIDATION_NOT_FOUND");
      const validation = lockedValidation.rows[0];
      const requestFingerprint = createHash("sha256").update(JSON.stringify({
        categoryCode: parsed.data.categoryCode,
        billerCode: parsed.data.billerCode,
        productCode: parsed.data.productCode,
        amountKobo: parsed.data.amountKobo,
        validationId: parsed.data.validationId,
        customerReferenceHash: validation.customer_reference_hash
      })).digest("hex");

      const existing = await client.query(
        "SELECT id,status,request_fingerprint FROM bill_payment_transactions WHERE user_id=$1 AND idempotency_key=$2",
        [req.userId, parsed.data.idempotencyKey]
      );
      if (existing.rowCount) {
        const prior = existing.rows[0];
        if (prior.request_fingerprint !== requestFingerprint) throw new Error("BILL_PAYMENT_IDEMPOTENCY_CONFLICT");
        return { id: prior.id as string, status: prior.status as string, reused: true };
      }
      if (validation.consumed_by_transaction_id ||
          validation.category_code !== parsed.data.categoryCode ||
          validation.biller_code !== parsed.data.billerCode ||
          validation.product_code !== parsed.data.productCode ||
          new Date(validation.expires_at).getTime() <= Date.now()) {
        throw new Error("BILL_PAYMENT_VALIDATION_UNAVAILABLE");
      }
      const inserted = await client.query(
        "INSERT INTO bill_payment_transactions(user_id,idempotency_key,request_fingerprint,provider,environment,category_code,biller_code,product_code,customer_reference_hash,amount_kobo,status,validation_reference) " +
        "VALUES($1,$2,$3,'monnify',$4,$5,$6,$7,$8,$9,'validated',$10) RETURNING id,status",
        [req.userId, parsed.data.idempotencyKey, requestFingerprint, getMonnifyBillsEnvironment(),
          parsed.data.categoryCode, parsed.data.billerCode, parsed.data.productCode,
          validation.customer_reference_hash, parsed.data.amountKobo, validation.validation_reference]
      );
      const transaction = inserted.rows[0];
      await client.query(
        "UPDATE bill_payment_customer_validations SET consumed_by_transaction_id=$1 WHERE id=$2",
        [transaction.id, parsed.data.validationId]
      );
      await client.query(
        "INSERT INTO bill_payment_transaction_events(transaction_id,event_type,from_status,to_status,metadata) VALUES($1,'intent_created','created','validated',$2::jsonb)",
        [transaction.id, JSON.stringify({ amountKobo: parsed.data.amountKobo, environment: getMonnifyBillsEnvironment() })]
      );
      return { id: transaction.id as string, status: transaction.status as string, reused: false };
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.status(result.reused ? 200 : 201).json({
      transactionId: result.id,
      status: result.status,
      idempotentReplay: result.reused,
      processingEnabled: false,
      message: "Transaction prepared. No wallet debit or bill purchase has been made."
    });
  } catch (error) {
    if (error instanceof Error && error.message === "BILL_PAYMENT_IDEMPOTENCY_CONFLICT") {
      res.status(409).json({ error: "This request key was already used for different transaction details." }); return;
    }
    if (error instanceof Error && error.message === "BILL_PAYMENT_VALIDATION_UNAVAILABLE") {
      res.status(409).json({ error: "Customer validation has already been used or has expired. Verify the customer again." }); return;
    }
    if (error instanceof Error && error.message === "BILL_PAYMENT_VALIDATION_NOT_FOUND") {
      res.status(404).json({ error: "Customer validation was not found. Verify the customer again." }); return;
    }
    res.status(500).json({ error: "The bill-payment transaction could not be prepared." });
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

router.get("/bill-payments/transactions/:transactionId/events", async (req: AuthRequest, res) => {
  const parsed = z.string().uuid().safeParse(req.params.transactionId);
  if (!parsed.success || !req.userId) { res.status(400).json({ error: "Invalid transaction reference." }); return; }
  try {
    const owner = await pool.query(
      "SELECT id FROM bill_payment_transactions WHERE id=$1 AND user_id=$2",
      [parsed.data, req.userId]
    );
    if (!owner.rowCount) { res.status(404).json({ error: "Bill payment transaction not found." }); return; }
    const result = await pool.query(
      "SELECT e.event_type,e.from_status,e.to_status,e.created_at " +
      "FROM bill_payment_transaction_events e " +
      "INNER JOIN bill_payment_transactions t ON t.id=e.transaction_id " +
      "WHERE t.id=$1 AND t.user_id=$2 ORDER BY e.created_at ASC,e.id ASC",
      [parsed.data, req.userId]
    );
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ events: result.rows.map(serializeBillPaymentEvent) });
  } catch {
    res.status(500).json({ error: "Transaction status history is temporarily unavailable." });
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
