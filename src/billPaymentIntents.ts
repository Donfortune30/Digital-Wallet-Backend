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
