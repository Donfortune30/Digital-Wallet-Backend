import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { AuthRequest, requireAuth } from "./auth";
import { pool } from "./db";

const router = Router();
const sessionIdSchema = z.string().uuid();
router.use(requireAuth);
router.use(rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: true, legacyHeaders: false }));

router.get("/me/sessions", async (req: AuthRequest, res) => {
  const result = await pool.query(
    `SELECT s.id,s.device_name,s.created_at,s.last_active_at,s.expires_at
     FROM customer_sessions s JOIN users u ON u.id=s.user_id
     WHERE s.user_id=$1 AND s.session_version=u.session_version AND s.revoked_at IS NULL AND s.expires_at>NOW()
     ORDER BY last_active_at DESC,created_at DESC`,
    [req.userId]
  );
  res.json({ sessions: result.rows.map(row => ({
    id: row.id, deviceName: row.device_name, createdAt: row.created_at,
    lastActiveAt: row.last_active_at, expiresAt: row.expires_at,
    isCurrent: row.id === req.sessionId
  })) });
});

router.post("/me/sessions/current/revoke", async (req: AuthRequest, res) => {
  const result = await pool.query(
    "UPDATE customer_sessions SET revoked_at=NOW() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL RETURNING id",
    [req.sessionId, req.userId]
  );
  if (!result.rowCount) { res.status(404).json({ error: "Current device session was not found." }); return; }
  res.json({ success: true, revoked: true });
});

router.delete("/me/sessions/:sessionId", async (req: AuthRequest, res) => {
  const parsed = sessionIdSchema.safeParse(req.params.sessionId);
  if (!parsed.success) { res.status(400).json({ error: "Invalid session identifier." }); return; }
  if (parsed.data === req.sessionId) {
    res.status(400).json({ error: "Use Sign out to end the current device session." }); return;
  }
  const result = await pool.query(
    "UPDATE customer_sessions SET revoked_at=NOW() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL AND expires_at>NOW() RETURNING id",
    [parsed.data, req.userId]
  );
  if (!result.rowCount) { res.status(404).json({ error: "Active device session not found." }); return; }
  res.json({ success: true, revoked: true });
});

router.post("/me/sessions/revoke-others", async (req: AuthRequest, res) => {
  const result = await pool.query(
    "UPDATE customer_sessions SET revoked_at=NOW() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL AND expires_at>NOW() RETURNING id",
    [req.userId, req.sessionId]
  );
  res.json({ success: true, revokedCount: result.rowCount ?? 0 });
});

export default router;
