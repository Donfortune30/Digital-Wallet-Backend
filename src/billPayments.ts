import { Router } from "express";
import { requireAuth } from "./auth";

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
  return {
    provider: "monnify",
    categories: BILL_PAYMENT_CATEGORIES,
    catalogueAvailable: false,
    providerCredentialsPresent: monnifyCredentialsPresent,
    providerActivationConfirmed,
    financialPartnerApproved,
    liveVendingEnabled,
    status: "preparation",
    message: "Bill payments are being prepared. Live purchases are not yet available."
  };
}

const router = Router();
router.use(requireAuth);

router.get("/bill-payments/readiness", (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.json(billPaymentReadiness());
});

router.get("/bill-payments/categories", (_req, res) => {
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ categories: BILL_PAYMENT_CATEGORIES });
});

// Deliberately no quote, debit, or vend endpoint until Monnify activation,
// licensed custody/settlement arrangements, and end-to-end certification exist.

export default router;
