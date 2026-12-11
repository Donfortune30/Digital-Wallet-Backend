import type { ResolvedBankAccount } from "./bankAccounts";

const FLUTTERWAVE_API = "https://api.flutterwave.com/v3";

export type FlutterwaveBank = { code: string; name: string };

function testSecret(): string {
  const secret = process.env.FLUTTERWAVE_SECRET_KEY ?? "";
  if (!secret.startsWith("FLWSECK_TEST-")) throw new Error("FLUTTERWAVE_TEST_PROVIDER_NOT_CONFIGURED");
  return secret;
}

export function flutterwaveTestConfigured(): boolean {
  return (process.env.FLUTTERWAVE_SECRET_KEY ?? "").startsWith("FLWSECK_TEST-");
}

export function parseFlutterwaveBanks(
  httpOk: boolean,
  body: { status?: string; data?: Array<{ code?: string | number; name?: string }> }
): FlutterwaveBank[] {
  if (!httpOk || body.status !== "success" || !Array.isArray(body.data)) {
    throw new Error("FLUTTERWAVE_BANK_LIST_FAILED");
  }
  return body.data.flatMap(bank => {
    const code = typeof bank.code === "number" ? String(bank.code) : bank.code;
    const name = bank.name?.trim();
    return typeof code === "string" && /^\\d{2,10}$/.test(code) && name
      ? [{ code, name }]
      : [];
  });
}

export async function listFlutterwaveBanks(): Promise<FlutterwaveBank[]> {
  const response = await fetch(FLUTTERWAVE_API + "/banks/NG", {
    headers: { Authorization: "Bearer " + testSecret(), Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  let body: { status?: string; data?: Array<{ code?: string | number; name?: string }> };
  try { body = await response.json() as typeof body; }
  catch { throw new Error("FLUTTERWAVE_BANK_LIST_FAILED"); }
  return parseFlutterwaveBanks(response.ok, body);
}

export function parseFlutterwaveResolution(
  httpOk: boolean,
  body: { status?: string; data?: { account_number?: string; account_name?: string } },
  expectedAccountNumber: string
): ResolvedBankAccount {
  if (!httpOk || body.status !== "success") throw new Error("FLUTTERWAVE_RESOLUTION_FAILED");
  const returnedNumber = body.data?.account_number?.replace(/\\D/g, "");
  if (!returnedNumber || returnedNumber !== expectedAccountNumber) throw new Error("FLUTTERWAVE_RESOLUTION_FAILED");
  const accountName = body.data?.account_name?.trim();
  if (!accountName || accountName.length > 120) throw new Error("FLUTTERWAVE_RESOLUTION_FAILED");
  return { accountName };
}

export async function resolveWithFlutterwave(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
  const response = await fetch(FLUTTERWAVE_API + "/accounts/resolve", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + testSecret(),
      Accept: "application/json",
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ account_number: accountNumber, account_bank: bankCode }),
    signal: AbortSignal.timeout(12_000)
  });
  let body: { status?: string; data?: { account_number?: string; account_name?: string } };
  try { body = await response.json() as typeof body; }
  catch { throw new Error("FLUTTERWAVE_RESOLUTION_FAILED"); }
  return parseFlutterwaveResolution(response.ok, body, accountNumber);
}
