export const BILL_PAYMENT_STATES = [
  "created", "validated", "submitted", "pending", "succeeded", "failed", "reversed"
] as const;
export type BillPaymentState = typeof BILL_PAYMENT_STATES[number];

const transitions: Record<BillPaymentState, readonly BillPaymentState[]> = {
  created: ["validated", "failed"],
  validated: ["submitted", "failed"],
  submitted: ["pending", "succeeded", "failed"],
  pending: ["succeeded", "failed"],
  succeeded: ["reversed"],
  failed: ["reversed"],
  reversed: []
};

export function canTransitionBillPayment(from: BillPaymentState, to: BillPaymentState): boolean {
  return transitions[from].includes(to);
}

export function assertBillPaymentTransition(from: BillPaymentState, to: BillPaymentState): void {
  if (!canTransitionBillPayment(from, to)) {
    throw new Error("BILL_PAYMENT_INVALID_STATE_TRANSITION");
  }
}

export function billPaymentNextState(
  current: BillPaymentState,
  providerResult: "accepted" | "in_progress" | "success" | "failure" | "reversal"
): BillPaymentState {
  const next: BillPaymentState = providerResult === "accepted" ? "submitted"
    : providerResult === "in_progress" ? "pending"
    : providerResult === "success" ? "succeeded"
    : providerResult === "failure" ? "failed" : "reversed";
  assertBillPaymentTransition(current, next);
  return next;
}

/** Hash customer identifiers before persistence; never store meter, phone or smartcard values in event metadata. */
export function fingerprintCustomerReference(value: string): string {
  const normalized = value.trim();
  if (normalized.length < 3 || normalized.length > 80) {
    throw new Error("BILL_PAYMENT_CUSTOMER_REFERENCE_INVALID");
  }
  // Node's built-in crypto is loaded lazily to keep this module server-only.
  return require("node:crypto").createHash("sha256").update(normalized, "utf8").digest("hex");
}
