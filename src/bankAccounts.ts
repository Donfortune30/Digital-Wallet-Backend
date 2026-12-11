import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AuthRequest, requireAuth } from "./auth";
import { flutterwaveTestConfigured, listFlutterwaveBanks, resolveWithFlutterwave } from "./flutterwave";

const router = Router();

export type BankOption = { name: string; code: string };
export type ResolvedBankAccount = { accountName: string };

export function parseBankResolutionInput(value: unknown):
  | { success: true; data: { accountNumber: string; bankCode: string } }
  | { success: false } {
  const parsed = z.object({
    accountNumber: z.string().regex(/^\\d{10}$/),
    bankCode: z.string().regex(/^\\d{2,10}$/)
  }).strict().safeParse(value);
  return parsed.success ? { success: true, data: parsed.data } : { success: false };
}

export async function listNigerianBanks(): Promise<BankOption[]> {
  if (!flutterwaveTestConfigured()) throw new Error("FLUTTERWAVE_TEST_PROVIDER_NOT_CONFIGURED");
  const banks = await listFlutterwaveBanks();
  return banks
    .map(bank => ({ name: bank.name.trim(), code: bank.code }))
    .filter(bank => bank.name.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function resolveNigerianBankAccount(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
  if (!flutterwaveTestConfigured()) throw new Error("FLUTTERWAVE_TEST_PROVIDER_NOT_CONFIGURED");
  return resolveWithFlutterwave(accountNumber, bankCode);
}

const bankListLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const resolutionLimit = rateLimit({ windowMs: 60_000, limit: 8, standardHeaders: true, legacyHeaders: false });

router.get("/banks", requireAuth, bankListLimit, async (_req, res) => {
  try {
    const banks = await listNigerianBanks();
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.json({ banks });
  } catch (error) {
    if (error instanceof Error && error.message === "FLUTTERWAVE_TEST_PROVIDER_NOT_CONFIGURED") {
      res.status(503).json({ error: "Bank verification is not configured for the test environment." }); return;
    }
    console.warn("Flutterwave bank list unavailable", { provider: "flutterwave", reason: "bank_list_unavailable" });
    res.status(502).json({ error: "Bank list is temporarily unavailable. Please try again." });
  }
});

router.post("/bank-accounts/resolve", requireAuth, resolutionLimit, async (req: AuthRequest, res) => {
  const parsed = parseBankResolutionInput(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "Choose a bank and enter a valid 10-digit account number." }); return;
  }
  try {
    const result = await resolveNigerianBankAccount(parsed.data.accountNumber, parsed.data.bankCode);
    res.setHeader("Cache-Control", "no-store");
    res.json({ status: "verified", accountName: result.accountName, verifiedAt: new Date().toISOString(), provider: "flutterwave" });
  } catch (error) {
    if (error instanceof Error && error.message === "FLUTTERWAVE_TEST_PROVIDER_NOT_CONFIGURED") {
      res.status(503).json({ error: "Bank verification is not configured for the test environment." }); return;
    }
    const reason = error instanceof Error && error.message === "FLUTTERWAVE_RESOLUTION_FAILED"
      ? "provider_rejected_or_invalid_response"
      : error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")
        ? "provider_timeout"
        : error instanceof TypeError ? "provider_network_error" : "unexpected_provider_error";
    console.warn("Flutterwave bank account resolution failed", { provider: "flutterwave", reason });
    res.status(502).json({ error: "We could not verify these bank details. Flutterwave could not confirm the account. Please check the details and try again." });
  }
});

export default router;
