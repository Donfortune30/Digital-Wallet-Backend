import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AuthRequest, requireAuth } from "./auth";
import { flutterwaveTestConfigured, listFlutterwaveBanks, mapFlutterwaveBankCode, resolveWithFlutterwave } from "./flutterwave";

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

export class BankResolutionFailure extends Error {
  constructor(readonly reason: string, readonly httpStatus?: number, readonly retryAfterSeconds?: number) { super("ACCOUNT_RESOLUTION_FAILED"); }
}

export function parsePaystackResolution(httpOk: boolean, body: PaystackEnvelope<{ account_number?: string; account_name?: string }>, expectedAccountNumber: string, httpStatus?: number, retryAfterSeconds?: number): ResolvedBankAccount {
  if (!httpOk) throw new BankResolutionFailure(httpStatus === 429 ? "provider_rate_limited" : "provider_http_error", httpStatus, retryAfterSeconds);
  if (body.status !== true) throw new BankResolutionFailure("provider_rejected_request");
  const returnedNumber = body.data?.account_number?.replace(/\D/g, "");
  if (!returnedNumber) throw new BankResolutionFailure("provider_account_number_missing");
  if (returnedNumber !== expectedAccountNumber) throw new BankResolutionFailure("provider_account_number_mismatch");
  const accountName = body.data?.account_name?.trim();
  if (!accountName) throw new BankResolutionFailure("provider_account_name_missing");
  if (accountName.length > 120) throw new BankResolutionFailure("provider_account_name_invalid");
  return { accountName };
}

function failureReason(error: unknown): string {
  if (error instanceof BankResolutionFailure) return error.reason;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) return "provider_timeout";
  if (error instanceof TypeError) return "provider_network_error";
  if (error instanceof Error && error.message === "TEST_PROVIDER_NOT_CONFIGURED") return "test_provider_not_configured";
  return "unexpected_provider_response";
}

export function parseProviderRetryAfterSeconds(
  resetHeader: string | null,
  retryAfterHeader: string | null,
  nowMs = Date.now()
): number {
  const parseNumeric = (value: string | null): number | null => {
    if (!value || !/^\d+$/.test(value.trim())) return null;
    const parsed = Number(value.trim());
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    // x-ratelimit-reset may be a Unix timestamp; Retry-After is a duration.
    return parsed >= 1_000_000_000
      ? Math.ceil(parsed - nowMs / 1000)
      : Math.ceil(parsed);
  };
  const resetSeconds = parseNumeric(resetHeader);
  const retrySeconds = parseNumeric(retryAfterHeader) ??
    (retryAfterHeader && Number.isNaN(Number(retryAfterHeader))
      ? Math.ceil((Date.parse(retryAfterHeader) - nowMs) / 1000)
      : null);
  const candidate = resetSeconds ?? retrySeconds;
  // If Paystack omits or sends an unreadable reset header, fail closed for 15 minutes.
  return Math.min(900, Math.max(1, candidate && Number.isFinite(candidate) ? candidate : 900));
}

export async function resolveNigerianBankAccount(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
  const response = await fetch(PAYSTACK_API + "/bank/resolve?account_number=" + encodeURIComponent(accountNumber) + "&bank_code=" + encodeURIComponent(bankCode), {
    headers: { Authorization: "Bearer " + testSecret(), Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  let body: PaystackEnvelope<{ account_number?: string; account_name?: string }>;
  try { body = await response.json() as PaystackEnvelope<{ account_number?: string; account_name?: string }>; }
  catch { throw new BankResolutionFailure("provider_invalid_json", response.status); }
  const resetHeader = response.headers.get("x-ratelimit-reset");
  const retryAfterHeader = response.headers.get("retry-after");
  const retryAfterSeconds = response.status === 429
    ? parseProviderRetryAfterSeconds(resetHeader, retryAfterHeader)
    : undefined;
  return parsePaystackResolution(response.ok, body, accountNumber, response.status, retryAfterSeconds);
}

const bankListLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });
const resolutionLimit = rateLimit({ windowMs: 60_000, limit: 8, standardHeaders: true, legacyHeaders: false });

// Paystack's test-mode quota is shared by the integration. Respect its reset window
// locally so one running instance does not continue sending requests after a 429.
let providerCooldownUntil = 0;
function currentProviderCooldownSeconds(): number {
  return Math.max(0, Math.ceil((providerCooldownUntil - Date.now()) / 1000));
}

async function resolveWithFlutterwaveUsingBankIdentity(accountNumber: string, paystackBankCode: string): Promise<ResolvedBankAccount> {
  // Never assume provider bank codes are interchangeable. Resolve the selected
  // Paystack code to its bank name, then match that identity against Flutterwave's
  // current Nigerian bank directory. Ambiguous or missing matches fail closed.
  const paystackBanks = await listNigerianBanks();
  const selectedBank = paystackBanks.find(bank => bank.code === paystackBankCode);
  if (!selectedBank) throw new Error("BANK_IDENTITY_NOT_FOUND");
  const flutterwaveBanks = await listFlutterwaveBanks();
  const flutterwaveBankCode = mapFlutterwaveBankCode(selectedBank.name, flutterwaveBanks);
  if (!flutterwaveBankCode) throw new Error("FLUTTERWAVE_BANK_MAPPING_NOT_FOUND");
  return resolveWithFlutterwave(accountNumber, flutterwaveBankCode);
}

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
  const cooldownSeconds = currentProviderCooldownSeconds();
  if (cooldownSeconds > 0) {
    if (flutterwaveTestConfigured()) {
      try {
        const result = await resolveWithFlutterwaveUsingBankIdentity(parsed.data.accountNumber, parsed.data.bankCode);
        res.setHeader("Cache-Control", "no-store");
        res.json({ status: "verified", accountName: result.accountName, verifiedAt: new Date().toISOString(), provider: "flutterwave" });
      } catch {
        console.warn("Fallback bank account resolution failed", { provider: "flutterwave", reason: "fallback_provider_unavailable" });
        res.status(502).json({ error: "We could not verify these bank details right now. Please try again shortly." });
      }
      return;
    }
    res.setHeader("Retry-After", String(cooldownSeconds));
    res.status(429).json({ error: "Account verification is temporarily busy. Please wait before trying again.", retryAfterSeconds: cooldownSeconds });
    return;
  }
  try {
    const result = await resolveNigerianBankAccount(parsed.data.accountNumber, parsed.data.bankCode);
    res.setHeader("Cache-Control", "no-store");
    res.json({ status: "verified", accountName: result.accountName, verifiedAt: new Date().toISOString() });
  } catch (error) {
    if (error instanceof Error && error.message === "TEST_PROVIDER_NOT_CONFIGURED") {
      res.status(503).json({ error: "Bank verification is not configured for the test environment." }); return;
    }
    // Log only the HTTP status and a fixed reason category. Never log provider bodies,
    // account numbers, bank details, authorization headers, or credentials.
    const providerFailure = error instanceof BankResolutionFailure ? error : null;
    if (providerFailure?.httpStatus === 429) {
      const retryAfterSeconds = providerFailure.retryAfterSeconds ?? 60;
      providerCooldownUntil = Math.max(providerCooldownUntil, Date.now() + retryAfterSeconds * 1000);
      console.warn("Paystack bank account resolution rate limited", {
        reason: "provider_rate_limited",
        providerHttpStatus: 429,
        retryAfterSeconds
      });
      if (flutterwaveTestConfigured()) {
        try {
          const result = await resolveWithFlutterwaveUsingBankIdentity(parsed.data.accountNumber, parsed.data.bankCode);
          res.setHeader("Cache-Control", "no-store");
          res.json({ status: "verified", accountName: result.accountName, verifiedAt: new Date().toISOString(), provider: "flutterwave" });
        } catch {
          console.warn("Fallback bank account resolution failed", { provider: "flutterwave", reason: "fallback_provider_unavailable" });
          res.status(502).json({ error: "We could not verify these bank details right now. Please try again shortly." });
        }
        return;
      }
      res.setHeader("Retry-After", String(retryAfterSeconds));
      res.status(429).json({ error: "Paystack is temporarily limiting account checks. Please wait before trying again.", retryAfterSeconds });
      return;
    }
    console.warn("Paystack bank account resolution failed", {
      reason: failureReason(error),
      providerHttpStatus: providerFailure?.httpStatus ?? null
    });
    res.status(502).json({ error: "We could not verify these bank details. The bank provider could not confirm the account. Please try again later or check the details." });
  }
});

export default router;
