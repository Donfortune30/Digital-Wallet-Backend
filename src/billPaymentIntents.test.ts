import test from "node:test";
import assert from "node:assert/strict";
import { extractMonnifyValidationReference } from "./billPaymentIntents";

test("extracts Monnify validation references from direct and nested response shapes", () => {
  assert.equal(extractMonnifyValidationReference({ validationReference: "  VAL-123 " }), "VAL-123");
  assert.equal(extractMonnifyValidationReference({ responseBody: { data: { validation_reference: "VAL-456" } } }), "VAL-456");
});

test("does not accept empty, oversized, or absent validation references", () => {
  assert.equal(extractMonnifyValidationReference({ validationReference: " " }), null);
  assert.equal(extractMonnifyValidationReference({ validationReference: "x".repeat(129) }), null);
  assert.equal(extractMonnifyValidationReference({ customerName: "Test User" }), null);
});

test("Monnify validation reference is required only when vendInstruction explicitly requires it", async () => {
  const { monnifyRequiresValidationReference } = await import("./billPaymentIntents");
  assert.equal(monnifyRequiresValidationReference({ vendInstruction: { requireValidationRef: true } }), true);
  assert.equal(monnifyRequiresValidationReference({ vendInstruction: { requireValidationRef: false } }), false);
  assert.equal(monnifyRequiresValidationReference({ responseBody: { vendInstruction: { requireValidationRef: true } } }), true);
  assert.equal(monnifyRequiresValidationReference({}), false);
});
