import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AuthRequest, requireAuth } from "./auth";
import { monnifyTestConfigured, listMonnifyBanks, resolveWithMonnify } from "./monnify";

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
  if (!monnifyTestConfigured()) throw new Error("MONNIFY_TEST_PROVIDER_NOT_CONFIGURED");
  const banks = await listMonnifyBanks();
  return banks
    .map(bank => ({ name: bank.name.trim(), code: bank.code }))
    .filter(bank => bank.name.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function resolveNigerianBankAccount(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
  if (!monnifyTestConfigured()) throw new Error("MONNIFY_TEST_PROVIDER_NOT_CONFIGURED");
  return resolveWithMonnify(accountNumber, bankCode);
}

const bankListLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const resolutionLimit = rateLimit({ windowMs: 60_000, limit: 8, standardHeaders: true, legacyHeaders: false });

router.get("/banks", requireAuth, bankListLimit, async (_req, res) => {
  try {
    const banks = await listNigerianBanks();
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ banks });
  } catch (error) {
    if (error instanceof Error && error.message === "MONNIFY_TEST_PROVIDER_NOT_CONFIGURED") {
      res.status(503).json({ error: "Bank verification is not configured for the test environment." }); return;
    }
    const reason = error instanceof Error ? error.message : "unknown";
    console.warn("Monnify bank list unavailable", { provider: "monnify", reason: safeMonnifyReason(reason) });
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
    res.json({ status: "verified", accountName: result.accountName, verifiedAt: new Date().toISOString(), provider: "monnify" });
  } catch (error) {
    const reason = error instanceof Error ? error.message : "unknown";
    console.warn("Monnify bank account resolution failed", {
      provider: "monnify",
      reason: safeMonnifyReason(reason)
    });
    res.status(502).json({ error: "We could not verify this account right now. Please confirm the bank and account number, then try again." });
  }
});

function safeMonnifyReason(reason: string): string {
  return [
    "MONNIFY_AUTH_FAILED",
    "MONNIFY_BANK_LIST_FAILED",
    "MONNIFY_RESOLUTION_FAILED",
    "MONNIFY_PROVIDER_UNAVAILABLE",
    "MONNIFY_TEST_PROVIDER_NOT_CONFIGURED",
    "TimeoutError",
    "AbortError"
  ].includes(reason) ? reason : "unexpected_provider_error";
}

export default router;
