import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AuthRequest, requireAuth } from "./auth";

const router = Router();
const PAYSTACK_API = "https://api.paystack.co";

export type BankOption = { name: string; code: string };
export type ResolvedBankAccount = { accountName: string };

type PaystackEnvelope<T> = { status?: boolean; message?: string; data?: T };

function testSecret(): string {
  const secret = process.env.PAYSTACK_SECRET_KEY ?? "";
  if (!secret.startsWith("sk_test_")) throw new Error("TEST_PROVIDER_NOT_CONFIGURED");
  return secret;
}

export function parseBankResolutionInput(value: unknown):
  | { success: true; data: { accountNumber: string; bankCode: string } }
  | { success: false } {
  const parsed = z.object({
    accountNumber: z.string().regex(/^\d{10}$/),
    bankCode: z.string().regex(/^\d{2,6}$/)
  }).strict().safeParse(value);
  return parsed.success ? { success: true, data: parsed.data } : { success: false };
}

export async function listNigerianBanks(): Promise<BankOption[]> {
  const response = await fetch(`${PAYSTACK_API}/bank?country=nigeria&currency=NGN&perPage=100&page=1`, {
    headers: { Authorization: `Bearer ${testSecret()}`, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  const body = await response.json() as PaystackEnvelope<Array<{ name?: string; code?: string; active?: boolean }>>;
  if (!response.ok || body.status !== true || !Array.isArray(body.data)) throw new Error("BANK_LIST_UNAVAILABLE");
  return body.data
    .filter(bank => bank.active !== false && typeof bank.name === "string" && typeof bank.code === "string" && /^\d{2,6}$/.test(bank.code))
    .map(bank => ({ name: bank.name!.trim(), code: bank.code! }))
    .filter(bank => bank.name.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function resolveNigerianBankAccount(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
  const response = await fetch(
    `${PAYSTACK_API}/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
    {
      headers: { Authorization: `Bearer ${testSecret()}`, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000)
    }
  );
  const body = await response.json() as PaystackEnvelope<{ account_number?: string; account_name?: string }>;
  const returnedNumber = body.data?.account_number?.replace(/\D/g, "");
  const accountName = body.data?.account_name?.trim();
  if (!response.ok || body.status !== true || returnedNumber !== accountNumber || !accountName || accountName.length > 120) {
    throw new Error("ACCOUNT_RESOLUTION_FAILED");
  }
  return { accountName };
}

const bankListLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const resolutionLimit = rateLimit({ windowMs: 60_000, limit: 8, standardHeaders: true, legacyHeaders: false });

router.get("/banks", requireAuth, bankListLimit, async (_req, res) => {
  try {
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.json({ banks: await listNigerianBanks() });
  } catch (error) {
    if (error instanceof Error && error.message === "TEST_PROVIDER_NOT_CONFIGURED") {
      res.status(503).json({ error: "Bank verification is not configured for the test environment." }); return;
    }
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
    res.json({ status: "verified", accountName: result.accountName, verifiedAt: new Date().toISOString() });
  } catch (error) {
    if (error instanceof Error && error.message === "TEST_PROVIDER_NOT_CONFIGURED") {
      res.status(503).json({ error: "Bank verification is not configured for the test environment." }); return;
    }
    res.status(502).json({ error: "We could not verify these bank details. Check the account number and bank, then try again." });
  }
});

export default router;
