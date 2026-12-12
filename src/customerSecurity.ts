export function isValidCustomerPassword(value: string): boolean {
  return value.length >= 10 && value.length <= 72 && Buffer.byteLength(value, "utf8") <= 72 && /[A-Za-z]/.test(value) && /\\d/.test(value);
}
