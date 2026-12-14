import { Router } from "express";
import { pool } from "./db";

export interface PublicSupportInfo {
  email: string;
  phone: string;
  address: string;
}

export interface PublicFaq {
  id: number;
  question: string;
  answer: string;
}

export function sanitizePublicSupport(value: unknown): PublicSupportInfo {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { email: "", phone: "", address: "" };
  }
  const record = value as Record<string, unknown>;
  const safeString = (input: unknown, max: number): string =>
    typeof input === "string" ? input.trim().slice(0, max) : "";
  const email = safeString(record.email, 254);
  return {
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : "",
    phone: safeString(record.phone, 40),
    address: safeString(record.address, 300)
  };
}

const router = Router();

// Customer-facing support data only. Admin write routes remain protected separately.
router.get("/", async (_req, res) => {
  try {
    const [settings, faqs] = await Promise.all([
      pool.query("SELECT value FROM app_settings WHERE key='support'"),
      pool.query("SELECT id,question,answer FROM faqs ORDER BY position,id")
    ]);
    const support = sanitizePublicSupport(settings.rows[0]?.value);
    const safeFaqs: PublicFaq[] = faqs.rows
      .filter((row: { id?: unknown; question?: unknown; answer?: unknown }) =>
        Number.isSafeInteger(Number(row.id)) &&
        typeof row.question === "string" && row.question.trim().length > 0 &&
        typeof row.answer === "string" && row.answer.trim().length > 0)
      .map((row: { id: unknown; question: string; answer: string }) => ({
        id: Number(row.id),
        question: row.question.trim().slice(0, 300),
        answer: row.answer.trim().slice(0, 3000)
      }));
    res.json({ support, faqs: safeFaqs });
  } catch {
    res.status(503).json({ error: "Customer support information is temporarily unavailable." });
  }
});

export default router;
