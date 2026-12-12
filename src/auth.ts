import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { pool } from "./db";

export interface AuthRequest extends Request { userId?: string; }

export function sessionVersionMatches(tokenVersion: unknown, storedVersion: unknown): boolean {
  return Number(tokenVersion ?? 0) === Number(storedVersion ?? 0);
}

export function signToken(userId: string, sessionVersion = 0): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");
  return jwt.sign({ sub: userId, ver: sessionVersion }, secret, { expiresIn: "12h", issuer: "digital-wallet-api", audience: "digital-wallet-android" });
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const token = req.header("authorization")?.replace(/^Bearer\s+/i, "");
  const secret = process.env.JWT_SECRET;
  if (!token || !secret || secret.length < 32) {
    res.status(401).json({ error: "Authentication required." }); return;
  }
  try {
    const payload = jwt.verify(token, secret, { issuer: "digital-wallet-api", audience: "digital-wallet-android" }) as jwt.JwtPayload;
    if (typeof payload.sub !== "string" || (payload.ver !== undefined && !Number.isSafeInteger(payload.ver))) throw new Error("Invalid subject");
    req.userId = payload.sub;
    void pool.query("SELECT account_status,session_version FROM users WHERE id=$1", [payload.sub]).then(result => {
      if (!result.rowCount || result.rows[0].account_status !== "active") {
        res.status(403).json({ error: "This account is suspended or unavailable." }); return;
      }
      if (!sessionVersionMatches(payload.ver, result.rows[0].session_version)) {
        res.status(401).json({ error: "Your session has been revoked. Please sign in again." }); return;
      }
      next();
    }).catch(() => res.status(503).json({ error: "Account status could not be checked." }));
  } catch {
    res.status(401).json({ error: "Invalid or expired session." });
  }
}
