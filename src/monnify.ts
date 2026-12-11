import type { ResolvedBankAccount } from "./bankAccounts";

const MONNIFY_API = "https://sandbox.monnify.com/api";
type MonnifyBank = { code: string; name: string };
type MonnifyEnvelope<T> = {
  requestSuccessful?: boolean;
  responseCode?: string;
  responseMessage?: string;
  responseBody?: T;
};

let cachedToken: string | null = null;
let tokenExpiresAt = 0;
let tokenRequest: Promise<string> | null = null;

function credentials(): { apiKey: string; secretKey: string } {
  const apiKey = process.env.MONNIFY_API_KEY ?? "";
  const secretKey = process.env.MONNIFY_SECRET_KEY ?? "";
  if (!apiKey.startsWith("MK_TEST_") || !secretKey) {
    throw new Error("MONNIFY_TEST_PROVIDER_NOT_CONFIGURED");
  }
  return { apiKey, secretKey };
}

export function monnifyTestConfigured(): boolean {
  const apiKey = process.env.MONNIFY_API_KEY ?? "";
  return apiKey.startsWith("MK_TEST_") && Boolean(process.env.MONNIFY_SECRET_KEY);
}

export function parseMonnifyBanks(
  body: MonnifyEnvelope<Array<{ code?: string | number; name?: string }>>
): MonnifyBank[] {
  if (body.requestSuccessful !== true || body.responseCode !== "0" || !Array.isArray(body.responseBody)) {
    throw new Error("MONNIFY_BANK_LIST_FAILED");
  }
  return body.responseBody.flatMap(bank => {
    const code = typeof bank.code === "number" ? String(bank.code) : bank.code;
    const name = bank.name?.trim();
    return typeof code === "string" && /^\\d{2,10}$/.test(code) && name
      ? [{ code, name }]
      : [];
  });
}

export function parseMonnifyResolution(
  body: MonnifyEnvelope<{ accountNumber?: string; accountName?: string; bankCode?: string }>,
  expectedAccountNumber: string,
  expectedBankCode: string
): ResolvedBankAccount {
  const data = body.responseBody;
  if (body.requestSuccessful !== true || body.responseCode !== "0" || !data) {
    throw new Error("MONNIFY_RESOLUTION_FAILED");
  }
  const returnedNumber = data.accountNumber?.replace(/\\D/g, "");
  const accountName = data.accountName?.trim();
  if (returnedNumber !== expectedAccountNumber || data.bankCode !== expectedBankCode ||
      !accountName || accountName.length > 120) {
    throw new Error("MONNIFY_RESOLUTION_FAILED");
  }
  return { accountName };
}

async function getAccessToken(): Promise<string> {
  if (cachedToken && Date.now() < tokenExpiresAt) return cachedToken;
  if (tokenRequest) return tokenRequest;

  tokenRequest = (async () => {
    const { apiKey, secretKey } = credentials();
    const basic = Buffer.from(apiKey + ":" + secretKey, "utf8").toString("base64");
    const response = await fetch(MONNIFY_API + "/v1/auth/login", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000)
    });
    let body: MonnifyEnvelope<{ accessToken?: string; expiresIn?: number }>;
    try { body = await response.json() as typeof body; }
    catch { throw new Error("MONNIFY_AUTH_FAILED"); }
    const token = body.responseBody?.accessToken;
    if (!response.ok || body.requestSuccessful !== true || !token) {
      throw new Error("MONNIFY_AUTH_FAILED");
    }
    cachedToken = token;
    const expiresIn = Number(body.responseBody?.expiresIn ?? 3600);
    tokenExpiresAt = Date.now() + Math.max(60, expiresIn - 60) * 1000;
    return token;
  })();

  try { return await tokenRequest; }
  finally { tokenRequest = null; }
}

async function authenticatedGet(path: string): Promise<Response> {
  const token = await getAccessToken();
  return fetch(MONNIFY_API + path, {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
}

export async function listMonnifyBanks(): Promise<MonnifyBank[]> {
  const response = await authenticatedGet("/v1/banks");
  let body: MonnifyEnvelope<Array<{ code?: string | number; name?: string }>>;
  try { body = await response.json() as typeof body; }
  catch { throw new Error("MONNIFY_BANK_LIST_FAILED"); }
  if (!response.ok) throw new Error("MONNIFY_BANK_LIST_FAILED");
  return parseMonnifyBanks(body);
}

export async function resolveWithMonnify(accountNumber: string, bankCode: string): Promise<ResolvedBankAccount> {
  const query = new URLSearchParams({ accountNumber, bankCode });
  const response = await authenticatedGet("/v2/disbursements/account/validate?" + query.toString());
  let body: MonnifyEnvelope<{ accountNumber?: string; accountName?: string; bankCode?: string }>;
  try { body = await response.json() as typeof body; }
  catch { throw new Error("MONNIFY_RESOLUTION_FAILED"); }
  if (!response.ok) throw new Error("MONNIFY_RESOLUTION_FAILED");
  return parseMonnifyResolution(body, accountNumber, bankCode);
}
