import { BankResolutionFailure, ResolvedBankAccount } from "./bankAccounts";

const FLUTTERWAVE_API = "https://api.flutterwave.com/v3";

export function flutterwaveTestConfigured(): boolean {
  const secret = process.env.FLUTTERWAVE_SECRET_KEY ?? "";
  return secret.startsWith("FLWSECK_TEST-");
}

export function parseFlutterwaveResolution(
  httpOk: boolean,
  body: { status?: string; data?: { account_number?: string; account_name?: string } },
  expectedAccountNumber: string,
  httpStatus?: number
): ResolvedBankAccount {
  if (!httpOk) throw new BankResolutionFailure(httpStatus === 429 ? "fallback_rate_limited" : "fallback_http_error", httpStatus);
  if (body.status !== "success") throw new BankResolutionFailure("fallback_rejected_request", httpStatus);
  const returnedNumber = body.data?.account_number?.replace(/\D/g, "");
  if (!returnedNumber) throw new BankResolutionFailure("fallback_account_number_missing", httpStatus);
  if (returnedNumber !== expectedAccountNumber) throw new BankResolutionFailure("fallback_account_number_mismatch", httpStatus);
  const accountName = body.data?.account_name?.trim();
  if (!accountName || accountName.length > 120) throw new BankResolutionFailure("fallback_account_name_invalid", httpStatus);
  return { accountName };
}

export async function resolveWithFlutterwave(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
  const secret = process.env.FLUTTERWAVE_SECRET_KEY ?? "";
  if (!secret.startsWith("FLWSECK_TEST-")) throw new Error("FLUTTERWAVE_TEST_PROVIDER_NOT_CONFIGURED");
  const response = await fetch(FLUTTERWAVE_API + "/accounts/resolve", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + secret,
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ account_number: accountNumber, account_bank: bankCode }),
    signal: AbortSignal.timeout(12_000)
  });
  let body: { status?: string; data?: { account_number?: string; account_name?: string } };
  try { body = await response.json() as typeof body; }
  catch { throw new BankResolutionFailure("fallback_invalid_json", response.status); }
  return parseFlutterwaveResolution(response.ok, body, accountNumber, response.status);
}
