type MonnifyEnvelope<T = unknown> = {
  requestSuccessful?: boolean;
  responseCode?: string;
  responseMessage?: string;
  responseBody?: T;
};

type MonnifyBillsEnvironment = "SANDBOX" | "LIVE";
type MonnifyConfig = { apiKey: string; secret: string; apiBase: string; environment: MonnifyBillsEnvironment };
export type MonnifyBillRequeryStatus = "IN_PROGRESS" | "SUCCESS" | "FAILED";

let cachedToken: { value: string; expiresAt: number; environment: MonnifyBillsEnvironment } | null = null;
let tokenPromise: { environment: MonnifyBillsEnvironment; promise: Promise<string> } | null = null;

export function getMonnifyBillsEnvironment(env: NodeJS.ProcessEnv = process.env): MonnifyBillsEnvironment {
  const value = (env.MONNIFY_BILLS_ENV ?? "SANDBOX").trim().toUpperCase();
  if (value !== "SANDBOX" && value !== "LIVE") throw new Error("MONNIFY_BILLS_ENV_INVALID");
  return value;
}

function resolveCredentials(env: NodeJS.ProcessEnv): { apiKey: string; secret: string } {
  // Monnify uses the merchant's standard account API key and secret for Bills
  // Payment as well. Keep the legacy dedicated pair only as a migration fallback.
  const standardKey = env.MONNIFY_API_KEY ?? "";
  const standardSecret = env.MONNIFY_SECRET_KEY ?? "";
  if (standardKey && standardSecret) return { apiKey: standardKey, secret: standardSecret };
  return {
    apiKey: env.MONNIFY_BILLS_API_KEY ?? "",
    secret: env.MONNIFY_BILLS_SECRET_KEY ?? ""
  };
}

export function hasMonnifyBillsCredentials(env: NodeJS.ProcessEnv = process.env): boolean {
  const environment = getMonnifyBillsEnvironment(env);
  const { apiKey, secret } = resolveCredentials(env);
  return Boolean(apiKey && secret) && (environment === "LIVE" ? !apiKey.startsWith("MK_TEST_") : apiKey.startsWith("MK_TEST_"));
}

function config(): MonnifyConfig {
  const environment = getMonnifyBillsEnvironment();
  const { apiKey, secret } = resolveCredentials(process.env);
  if (!hasMonnifyBillsCredentials(process.env)) {
    throw new Error(environment === "LIVE"
      ? "MONNIFY_LIVE_BILLS_CREDENTIALS_NOT_CONFIGURED"
      : "MONNIFY_SANDBOX_BILLS_CREDENTIALS_NOT_CONFIGURED");
  }
  return {
    apiKey, secret, environment,
    apiBase: environment === "LIVE" ? "https://api.monnify.com/api" : "https://sandbox.monnify.com/api"
  };
}

async function accessToken(): Promise<string> {
  const settings = config();
  if (cachedToken && cachedToken.environment === settings.environment && Date.now() < cachedToken.expiresAt) return cachedToken.value;
  if (tokenPromise?.environment === settings.environment) return tokenPromise.promise;
  const promise = (async () => {
    const basic = Buffer.from(settings.apiKey + ":" + settings.secret, "utf8").toString("base64");
    const response = await fetch(settings.apiBase + "/v1/auth/login", {
      method: "POST", headers: { Authorization: "Basic " + basic, Accept: "application/json" },
      signal: AbortSignal.timeout(12_000)
    });
    let body: MonnifyEnvelope<{ accessToken?: string; expiresIn?: number }>;
    try { body = await response.json() as typeof body; } catch { throw new Error("MONNIFY_AUTH_FAILED"); }
    const access = body.responseBody?.accessToken;
    if (!response.ok || body.requestSuccessful !== true || !access) throw new Error("MONNIFY_AUTH_FAILED");
    cachedToken = { value: access, environment: settings.environment,
      expiresAt: Date.now() + Math.max(60, Number(body.responseBody?.expiresIn ?? 3600) - 60) * 1000 };
    return access;
  })();
  tokenPromise = { environment: settings.environment, promise };
  try { return await promise; }
  finally { if (tokenPromise?.promise === promise) tokenPromise = null; }
}

function classifyProviderFailureMessage(value: unknown): string {
  if (typeof value !== "string") return "UNCLASSIFIED_PROVIDER_MESSAGE";
  const message = value.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\\s+/g, " ").trim();
  if (/invalid (product|biller|category) code|product code (is )?invalid/.test(message)) return "INVALID_CATALOGUE_CODE";
  if (/invalid customer|customer (was )?not found|customer id (is )?invalid|no customer record/.test(message)) return "CUSTOMER_REFERENCE_REJECTED";
  if (/service (is )?(unavailable|inactive|disabled)|not enabled for (this )?account|not activated/.test(message)) return "BILLS_SERVICE_NOT_ACTIVE";
  if (/not authorized|unauthorized|permission denied|access denied/.test(message)) return "BILLS_ACCESS_NOT_AUTHORIZED";
  if (/unexpected error|internal server error|something went wrong|system error/.test(message)) return "PROVIDER_INTERNAL_ERROR";
  if (/validation (failed|error)|unable to validate/.test(message)) return "PROVIDER_VALIDATION_REJECTED";
  return "UNCLASSIFIED_PROVIDER_MESSAGE";
}

async function authenticatedRequest<T>(path: string, method: "GET" | "POST", payload?: unknown): Promise<T> {
  const settings = config();
  const bearer = await accessToken();
  const response = await fetch(settings.apiBase + path, {
    method,
    headers: { Authorization: "Bearer " + bearer, Accept: "application/json",
      ...(method === "POST" ? { "Content-Type": "application/json" } : {}) },
    ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
    signal: AbortSignal.timeout(12_000)
  });
  let body: MonnifyEnvelope<T>;
  try { body = await response.json() as typeof body; } catch { throw new Error("MONNIFY_BILLS_PROVIDER_FAILED"); }
  if (!response.ok || body.requestSuccessful !== true || body.responseCode !== "0" || body.responseBody === undefined) {
    const safeCode = typeof body.responseCode === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(body.responseCode)
      ? body.responseCode : "NO_CODE";
    // Never log the provider's free-form message: it may echo customer data.
    // Map only known generic phrases to a fixed, non-PII diagnostic category.
    const safeFailure = classifyProviderFailureMessage(body.responseMessage);
    throw new Error(`MONNIFY_BILLS_PROVIDER_REJECTED_${response.status}_${safeCode}_${safeFailure}`);
  }
  return body.responseBody;
}

export async function monnifyBillsGet<T>(path: string): Promise<T> {
  if (!path.startsWith("/v1/vas/bills-payment/") || path.includes("..") || path.includes("/vend") ||
      path.includes("/requery") || path.includes("/validate-customer")) {
    throw new Error("MONNIFY_BILLS_ROUTE_NOT_ALLOWED");
  }
  return authenticatedRequest<T>(path, "GET");
}

export async function monnifyBillsPost<T>(path: string, payload: unknown): Promise<T> {
  if (path !== "/v1/vas/bills-payment/validate-customer") throw new Error("MONNIFY_BILLS_ROUTE_NOT_ALLOWED");
  return authenticatedRequest<T>(path, "POST", payload);
}

export function parseMonnifyBillRequery(body: {
  status?: string;
  reference?: string;
  transactionReference?: string;
}, expectedReference: string): MonnifyBillRequeryStatus {
  const returnedReference = body.reference ?? body.transactionReference;
  if (returnedReference && returnedReference !== expectedReference) throw new Error("MONNIFY_BILLS_REFERENCE_MISMATCH");
  if (body.status === "IN_PROGRESS" || body.status === "SUCCESS" || body.status === "FAILED") return body.status;
  throw new Error("MONNIFY_BILLS_REQUERY_STATUS_UNKNOWN");
}

export async function monnifyBillsRequery(reference: string): Promise<MonnifyBillRequeryStatus> {
  if (!/^[A-Za-z0-9_-]{6,128}$/.test(reference)) throw new Error("MONNIFY_BILLS_REFERENCE_INVALID");
  const query = new URLSearchParams({ reference });
  const body = await authenticatedRequest<{
    status?: string; reference?: string; transactionReference?: string;
  }>("/v1/vas/bills-payment/requery?" + query.toString(), "GET");
  return parseMonnifyBillRequery(body, reference);
}
