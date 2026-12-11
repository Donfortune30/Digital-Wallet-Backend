import crypto from "node:crypto";

const API = "https://api.paystack.co";

export interface VerifiedPayment {
  status: string;
  reference: string;
  amount: number;
  currency: string;
  domain?: string;
}

export function validateVerifiedPayment(requestedReference: string, payment: VerifiedPayment): VerifiedPayment {
  if (!payment || payment.reference !== requestedReference) {
    throw new Error("Paystack verification reference mismatch.");
  }
  if (!Number.isSafeInteger(payment.amount) || payment.amount <= 0 || payment.currency !== "NGN") {
    throw new Error("Paystack returned invalid payment details.");
  }
  // This application intentionally remains in Paystack test mode.
  if (payment.domain !== "test") {
    throw new Error("Paystack payment is not from the test environment.");
  }
  return payment;
}

export async function initializePaystack(email: string, amountKobo: number, reference: string) {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key || !key.startsWith("sk_test_")) throw new Error("Test-mode Paystack secret key is not configured.");
  const response = await fetch(`${API}/transaction/initialize`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ email, amount: amountKobo, currency: "NGN", reference, metadata: { purpose: "wallet_funding" } }),
    signal: AbortSignal.timeout(15_000)
  });
  const body = await response.json() as { status: boolean; message: string; data?: { authorization_url: string; reference: string } };
  if (!response.ok || !body.status || !body.data || body.data.reference !== reference || typeof body.data.authorization_url !== "string") {
    throw new Error("Paystack could not safely initialize this payment.");
  }
  return body.data;
}

export async function verifyPaystack(reference: string): Promise<VerifiedPayment> {
  const key = process.env.PAYSTACK_SECRET_KEY;
  if (!key || !key.startsWith("sk_test_")) throw new Error("Test-mode Paystack secret key is not configured.");
  const response = await fetch(`${API}/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(15_000)
  });
  const body = await response.json() as { status: boolean; data?: VerifiedPayment };
  if (!response.ok || !body.status || !body.data) throw new Error("Paystack verification failed.");
  return validateVerifiedPayment(reference, body.data);
}

export function validWebhookSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!signature) return false;
  const signingSecret = process.env.PAYSTACK_WEBHOOK_SECRET;
  if (signature.startsWith("t=")) {
    if (!signingSecret || !signingSecret.startsWith("whsec_")) return false;
    const parts = signature.split(",");
    const timestamp = parts.find(p => p.startsWith("t="))?.slice(2);
    const time = Number(timestamp);
    if (!Number.isFinite(time) || Math.abs(Date.now() / 1000 - time) > 300) return false;
    const expected = crypto.createHmac("sha512", signingSecret).update(`${timestamp}.`).update(rawBody).digest("hex");
    return parts.filter(p => p.startsWith("v1=")).some(p => {
      const supplied = p.slice(3).split(":").at(-1) ?? "";
      return /^[a-f0-9]{128}$/.test(supplied) && crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(supplied, "hex"));
    });
  }
  const legacyKey = process.env.PAYSTACK_SECRET_KEY;
  if (!legacyKey || !legacyKey.startsWith("sk_test_")) return false;
  const expected = crypto.createHmac("sha512", legacyKey).update(rawBody).digest("hex");
  return /^[a-f0-9]{128}$/i.test(signature) && crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(signature, "hex"));
}
