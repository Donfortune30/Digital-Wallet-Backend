import { z } from "zod";

export interface PaymentTransactionRow {
  reference: string;
  amount_kobo: string | number;
  currency: string;
  status: string;
  created_at: Date | string;
}

export interface PaymentTransactionResponse {
  reference: string;
  title: string;
  amountKobo: number;
  currency: string;
  status: string;
  createdAt: string;
}

export function serializePaymentTransaction(row: PaymentTransactionRow): PaymentTransactionResponse {
  const amountKobo = Number(row.amount_kobo);
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) {
    throw new Error("Stored transaction amount is invalid.");
  }
  const createdAt = row.created_at instanceof Date ? row.created_at.toISOString() : new Date(row.created_at).toISOString();
  const normalizedStatus = row.status === "success" ? "successful"
    : row.status === "initialization_failed" ? "failed" : row.status.toLowerCase();
  return {
    reference: row.reference,
    title: "Paystack deposit",
    amountKobo,
    currency: row.currency,
    status: normalizedStatus,
    createdAt
  };
}


export const paymentTransactionHistoryQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10_000).default(0)
});

export function parsePaymentTransactionHistoryQuery(query: unknown) {
  return paymentTransactionHistoryQuerySchema.safeParse(query);
}
