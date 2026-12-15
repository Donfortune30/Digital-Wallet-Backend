import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { pool } from "./db";
import { AuthRequest, requireAuth } from "./auth";

const router = Router();
router.use(requireAuth);
const mutationLimit = rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: true, legacyHeaders: false });

function logNotificationFailure(operation: string, error: unknown): void {
  const candidate = error as { code?: unknown; name?: unknown } | null;
  const code = typeof candidate?.code === "string" && /^[A-Z0-9_]{1,32}$/.test(candidate.code)
    ? candidate.code
    : "UNCLASSIFIED";
  const errorName = typeof candidate?.name === "string" && /^[A-Za-z0-9_]{1,40}$/.test(candidate.name)
    ? candidate.name
    : "Error";
  // Never log notification content, user IDs, SQL parameters, or provider messages.
  console.error(JSON.stringify({ event: "customer_notification_operation_failed", operation, code, errorName }));
}

router.get("/me/notifications", async (req: AuthRequest, res) => {
  const parsed = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) }).safeParse(req.query);
  if (!parsed.success) { res.status(400).json({ error: "Notification limit must be between 1 and 100." }); return; }
  try {
    const [items, unread] = await Promise.all([
      pool.query(
        "SELECT id,category,title,message,reference,created_at,read_at FROM customer_notifications WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT $2",
        [req.userId, parsed.data.limit]
      ),
      pool.query("SELECT COUNT(*)::int AS count FROM customer_notifications WHERE user_id=$1 AND read_at IS NULL AND deleted_at IS NULL", [req.userId])
    ]);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({ notifications: items.rows, unreadCount: unread.rows[0].count });
  } catch (error) {
    logNotificationFailure("list", error);
    res.status(503).json({ error: "Notifications are temporarily unavailable." });
  }
});


router.delete("/me/notifications/:id", mutationLimit, async (req: AuthRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(404).json({ error: "Notification not found." }); return; }
  try {
    const result = await pool.query(
      "UPDATE customer_notifications SET deleted_at=NOW() WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id",
      [id.data, req.userId]
    );
    if (!result.rowCount) { res.status(404).json({ error: "Notification not found." }); return; }
    res.json({ success: true });
  } catch (error) {
    logNotificationFailure("delete", error);
    res.status(503).json({ error: "Notification could not be deleted." });
  }
});

router.patch("/me/notifications/read-all", mutationLimit, async (req: AuthRequest, res) => {
  try {
    const result = await pool.query(
      "UPDATE customer_notifications SET read_at=NOW() WHERE user_id=$1 AND read_at IS NULL AND deleted_at IS NULL",
      [req.userId]
    );
    res.json({ success: true, updatedCount: result.rowCount ?? 0 });
  } catch (error) {
    logNotificationFailure("mark_all_read", error);
    res.status(503).json({ error: "Notifications could not be marked as read." });
  }
});

router.patch("/me/notifications/:id/read", mutationLimit, async (req: AuthRequest, res) => {
  const id = z.string().uuid().safeParse(req.params.id);
  if (!id.success) { res.status(404).json({ error: "Notification not found." }); return; }
  try {
    const result = await pool.query(
      "UPDATE customer_notifications SET read_at=COALESCE(read_at,NOW()) WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id,read_at",
      [id.data, req.userId]
    );
    if (!result.rowCount) { res.status(404).json({ error: "Notification not found." }); return; }
    res.json({ success: true, notification: result.rows[0] });
  } catch (error) {
    logNotificationFailure("mark_read", error);
    res.status(503).json({ error: "Notification could not be updated." });
  }
});

export async function insertCustomerNotification(
  executor: { query: (sql: string, values?: unknown[]) => Promise<unknown> },
  userId: string, eventKey: string, category: "transaction" | "security" | "kyc" | "account",
  title: string, message: string, reference: string | null = null
): Promise<void> {
  await executor.query(
    "INSERT INTO customer_notifications(user_id,event_key,category,title,message,reference) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,event_key) DO NOTHING",
    [userId, eventKey.slice(0, 160), category, title.slice(0, 120), message.slice(0, 500), reference]
  );
}

export default router;
