import test from "node:test";
import assert from "node:assert/strict";
import { billAmountMatchesPricing, resolveBillProductPricing } from "./billProductPricing";

test("fixed bill products accept only the exact catalogue amount", () => {
  const pricing = resolveBillProductPricing({ productCode: "DATA_1GB", amount: 500 });
  assert.deepEqual(pricing, { kind: "fixed", amountKobo: 50_000 });
  assert.equal(billAmountMatchesPricing(50_000, pricing), true);
  assert.equal(billAmountMatchesPricing(49_900, pricing), false);
});

test("variable products require explicit valid provider minimum and maximum", () => {
  const pricing = resolveBillProductPricing({ amountType: "VARIABLE", minAmount: 100, maxAmount: 5000 });
  assert.deepEqual(pricing, { kind: "variable", minAmountKobo: 10_000, maxAmountKobo: 500_000 });
  assert.equal(billAmountMatchesPricing(10_000, pricing), true);
  assert.equal(billAmountMatchesPricing(500_001, pricing), false);
});

test("variable products without explicit bounds are rejected", () => {
  assert.deepEqual(resolveBillProductPricing({ isVariable: true }), { kind: "unsupported" });
  assert.deepEqual(resolveBillProductPricing({ minAmount: 500 }), { kind: "unsupported" });
});

test("invalid, fractional-kobo, negative and oversized catalogue amounts are rejected", () => {
  for (const amount of [-1, 0, "1.999", "abc", 50_000_001]) {
    assert.deepEqual(resolveBillProductPricing({ amount }), { kind: "unsupported" });
  }
  assert.equal(billAmountMatchesPricing(-1, { kind: "fixed", amountKobo: 100 }), false);
});
