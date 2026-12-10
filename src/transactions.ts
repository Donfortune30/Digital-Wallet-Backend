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
