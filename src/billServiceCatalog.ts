export type BillServiceKind = "airtime" | "data" | "electricity" | "tv" | "education";

export function classifyBillService(code: string, name: string): BillServiceKind | null {
  const key = (code + " " + name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (["airtime", "voice top up", "voice recharge", "mobile recharge"].some(term => key.includes(term))) return "airtime";
  if (["data", "internet bundle", "broadband"].some(term => key.includes(term))) return "data";
  if (["electricity", "electric power", "power utility", "meter token"].some(term => key.includes(term))) return "electricity";
  if (["television", "tv", "cable", "dstv", "gotv", "startimes"].some(term => key.includes(term))) return "tv";
  if (["education", "e pin", "epin", "exam", "waec", "neco", "jamb"].some(term => key.includes(term))) return "education";
  return null;
}

export function extractCatalogueItems(value: unknown, collectionKeys: string[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) return value.filter((item): item is Record<string, unknown> =>
    item !== null && typeof item === "object" && !Array.isArray(item));
  if (!value || typeof value !== "object") return [];
  const object = value as Record<string, unknown>;
  for (const key of [...collectionKeys, "responseBody", "content", "data", "items", "records", "result"]) {
    const nested = object[key];
    if (Array.isArray(nested)) return extractCatalogueItems(nested, collectionKeys);
    if (nested && typeof nested === "object") {
      const found = extractCatalogueItems(nested, collectionKeys);
      if (found.length) return found;
    }
  }
  return [];
}

export function catalogueCode(item: Record<string, unknown>, kind: "category" | "biller" | "product"): string {
  const keys = kind === "category"
    ? ["categoryCode", "category_code", "code", "id"]
    : kind === "biller" ? ["billerCode", "biller_code", "code", "id"]
      : ["productCode", "product_code", "code", "id"];
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" || typeof value === "number") {
      const text = String(value).trim();
      if (text && text !== "null") return text;
    }
  }
  return "";
}

export function catalogueName(item: Record<string, unknown>, kind: "category" | "biller" | "product"): string {
  const keys = kind === "category"
    ? ["categoryName", "category_name", "name", "description"]
    : kind === "biller" ? ["billerName", "biller_name", "name", "description"]
      : ["productName", "product_name", "name", "description"];
  for (const key of keys) {
    const value = item[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}
