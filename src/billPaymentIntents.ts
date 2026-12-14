/** Extract the provider validation token without persisting customer PII. */
export function extractMonnifyValidationReference(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || typeof value !== "object") return null;
  const object = value as Record<string, unknown>;
  for (const key of ["validationReference", "validation_reference", "validationRef", "validation_ref"]) {
    const candidate = object[key];
    if (typeof candidate === "string" && candidate.trim().length > 0 && candidate.trim().length <= 128) {
      return candidate.trim();
    }
  }
  for (const child of Object.values(object)) {
    if (child && typeof child === "object") {
      const found = extractMonnifyValidationReference(child, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

/** Monnify only requires a validation reference when vendInstruction says so. */
export function monnifyRequiresValidationReference(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const object = value as Record<string, unknown>;
  const instruction = object.vendInstruction;
  if (instruction && typeof instruction === "object") {
    return (instruction as Record<string, unknown>).requireValidationRef === true;
  }
  for (const child of Object.values(object)) {
    if (child && typeof child === "object" && monnifyRequiresValidationReference(child)) return true;
  }
  return false;
}
