export type BillProductPricing =
  | { kind: "fixed"; amountKobo: number }
  | { kind: "variable"; minAmountKobo: number; maxAmountKobo: number }
  | { kind: "unsupported" };

function field(object: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) if (object[key] !== undefined && object[key] !== null && object[key] !== "") return object[key];
  return undefined;
}

function moneyToKobo(value: unknown): number | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const text = String(value).trim();
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(text)) return null;
  const parts = text.split(".");
  const whole = parts[0] ?? "0";
  const fraction = parts[1] ?? "";
  const kobo = BigInt(whole) * 100n + BigInt((fraction + "00").slice(0, 2));
  if (kobo < 1n || kobo > 5_000_000_000n) return null;
  return Number(kobo);
}

/** Only accepts explicit provider catalogue pricing; it never invents variable limits. */
export function resolveBillProductPricing(product: Record<string, unknown>): BillProductPricing {
  const type = String(field(product, ["amountType", "amount_type", "priceType", "price_type", "pricingType", "pricing_type"]) ?? "").toUpperCase();
  const isVariable = product.isVariable === true || product.is_variable === true ||
    product.isFixed === false || product.is_fixed === false || type === "VARIABLE";
  const minRaw = field(product, ["minAmount", "min_amount", "minimumAmount", "minimum_amount"]);
  const maxRaw = field(product, ["maxAmount", "max_amount", "maximumAmount", "maximum_amount"]);
  if (isVariable || minRaw !== undefined || maxRaw !== undefined) {
    const minAmountKobo = moneyToKobo(minRaw);
    const maxAmountKobo = moneyToKobo(maxRaw);
    if (minAmountKobo === null || maxAmountKobo === null || minAmountKobo > maxAmountKobo) return { kind: "unsupported" };
    return { kind: "variable", minAmountKobo, maxAmountKobo };
  }
  const amountKobo = moneyToKobo(field(product, ["amount", "price", "fixedAmount", "fixed_amount"]));
  if (amountKobo !== null && (product.isFixed !== false && product.is_fixed !== false) && type !== "VARIABLE") {
    return { kind: "fixed", amountKobo };
  }
  return { kind: "unsupported" };
}

export function billAmountMatchesPricing(amountKobo: number, pricing: BillProductPricing): boolean {
  if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) return false;
  if (pricing.kind === "fixed") return amountKobo === pricing.amountKobo;
  if (pricing.kind === "variable") return amountKobo >= pricing.minAmountKobo && amountKobo <= pricing.maxAmountKobo;
  return false;
}
