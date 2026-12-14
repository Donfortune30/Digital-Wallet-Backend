type MonnifyEnvelope<T = unknown> = {
  requestSuccessful?: boolean;
  responseCode?: string;
  responseMessage?: string;
  responseBody?: T;
};

const API = "https://sandbox.monnify.com/api";
let token: string | null = null;
let tokenExpiresAt = 0;
let tokenPromise: Promise<string> | null = null;

function config() {
  const apiKey = process.env.MONNIFY_API_KEY ?? "";
  const secret = process.env.MONNIFY_SECRET_KEY ?? "";
  if (!apiKey.startsWith("MK_TEST_") || !secret) {
    throw new Error("MONNIFY_SANDBOX_CREDENTIALS_NOT_CONFIGURED");
  }
  return { apiKey, secret };
}

async function accessToken(): Promise<string> {
  if (token && Date.now() < tokenExpiresAt) return token;
  if (tokenPromise) return tokenPromise;
  tokenPromise = (async () => {
    const { apiKey, secret } = config();
    const basic = Buffer.from(apiKey + ":" + secret, "utf8").toString("base64");
    const response = await fetch(API + "/v1/auth/login", {
      method: "POST",
      headers: { Authorization: "Basic " + basic, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000)
    });
    let body: MonnifyEnvelope<{ accessToken?: string; expiresIn?: number }>;
    try { body = await response.json() as typeof body; }
    catch { throw new Error("MONNIFY_AUTH_FAILED"); }
    const access = body.responseBody?.accessToken;
    if (!response.ok || body.requestSuccessful !== true || !access) {
      throw new Error("MONNIFY_AUTH_FAILED");
    }
    token = access;
    tokenExpiresAt = Date.now() + Math.max(60, Number(body.responseBody?.expiresIn ?? 3600) - 60) * 1000;
    return access;
  })();
  try { return await tokenPromise; }
  finally { tokenPromise = null; }
}

export async function monnifyBillsGet<T>(path: string): Promise<T> {
  if (!path.startsWith("/v1/vas/bills-payment/") || path.includes("..") || path.includes("/vend") || path.includes("/requery") || path.includes("/validate-customer")) {
    throw new Error("MONNIFY_BILLS_ROUTE_NOT_ALLOWED");
  }
  const bearer = await accessToken();
  const response = await fetch(API + path, {
    headers: { Authorization: "Bearer " + bearer, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  let body: MonnifyEnvelope<T>;
  try { body = await response.json() as typeof body; }
  catch { throw new Error("MONNIFY_BILLS_PROVIDER_FAILED"); }
  if (!response.ok || body.requestSuccessful !== true || body.responseCode !== "0" || body.responseBody === undefined) {
    throw new Error("MONNIFY_BILLS_PROVIDER_FAILED");
  }
  return body.responseBody;
}

export async function monnifyBillsPost<T>(path: string, payload: unknown): Promise<T> {
  if (path !== "/v1/vas/bills-payment/validate-customer") {
    throw new Error("MONNIFY_BILLS_ROUTE_NOT_ALLOWED");
  }
  const bearer = await accessToken();
  const response = await fetch(API + path, {
    method: "POST",
    headers: { Authorization: "Bearer " + bearer, Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12_000)
  });
  let body: MonnifyEnvelope<T>;
  try { body = await response.json() as typeof body; }
  catch { throw new Error("MONNIFY_BILLS_PROVIDER_FAILED"); }
  if (!response.ok || body.requestSuccessful !== true || body.responseCode !== "0" || body.responseBody === undefined) {
    throw new Error("MONNIFY_BILLS_PROVIDER_FAILED");
  }
  return body.responseBody;
}
