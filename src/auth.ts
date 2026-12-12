import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import crypto from "node:crypto";
import { pool } from "./db";

export interface AuthRequest extends Request { userId?: string; sessionId?: string; }

export function sessionVersionMatches(tokenVersion: unknown, storedVersion: unknown): boolean {
  return Number(tokenVersion ?? 0) === Number(storedVersion ?? 0);
}

function jwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");
  return secret;
}

export function signToken(userId: string, sessionVersion = 0, sessionId = crypto.randomUUID()): string {
  return jwt.sign({ sub: userId, ver: sessionVersion, jti: sessionId }, jwtSecret(), {
    expiresIn: "12h", issuer: "digital-wallet-api", audience: "digital-wallet-android"
  });
}

export async function createCustomerSession(userId: string, sessionVersion: number, deviceName: string): Promise<string> {
  const sessionId = crypto.randomUUID();
  const token = signToken(userId, sessionVersion, sessionId);
  await pool.query(
    "INSERT INTO customer_sessions(id,user_id,device_name,session_version,expires_at) VALUES($1,$2,$3,$4,NOW()+INTERVAL '12 hours')",
    [sessionId, userId, deviceName.slice(0, 120), sessionVersion]
  );
  await pool.query(
    "INSERT INTO customer_notifications(user_id,event_key,category,title,message) VALUES($1,$2,'security','New sign-in','Your MARKPAY account was signed in on ' || $3 || '.') ON CONFLICT(user_id,event_key) DO NOTHING",
    [userId, "signin:" + sessionId, deviceName.slice(0, 120)]
  );
  return token;
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const token = req.header("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) { res.status(401).json({ error: "Authentication required." }); return; }
  try {
    const payload = jwt.verify(token, jwtSecret(), {
      issuer: "digital-wallet-api", audience: "digital-wallet-android"
    }) as jwt.JwtPayload;
    if (typeof payload.sub !== "string" || typeof payload.jti !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(payload.jti) ||
        (payload.ver !== undefined && !Number.isSafeInteger(payload.ver))) {
      throw new Error("Invalid session claims");
    }
    req.userId = payload.sub;
    req.sessionId = payload.jti;
    void pool.query(
      `SELECT u.account_status,u.session_version,s.id
       FROM customer_sessions s JOIN users u ON u.id=s.user_id
       WHERE s.id=$1 AND s.user_id=$2 AND s.revoked_at IS NULL AND s.expires_at>NOW()`,
      [payload.jti, payload.sub]
    ).then(async result => {
      if (!result.rowCount || result.rows[0].account_status !== "active") {
        res.status(401).json({ error: "This session is no longer active. Please sign in again." }); return;
      }
      if (!sessionVersionMatches(payload.ver, result.rows[0].session_version)) {
        res.status(401).json({ error: "Your session has been revoked. Please sign in again." }); return;
      }
      await pool.query("UPDATE customer_sessions SET last_active_at=NOW() WHERE id=$1", [payload.jti]);
      next();
    }).catch(() => res.status(503).json({ error: "Session status could not be checked." }));
  } catch {
    res.status(401).json({ error: "Invalid or expired session." });
  }
}
