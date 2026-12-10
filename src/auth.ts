import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

export interface AuthRequest extends Request { userId?: string; }

export function signToken(userId: string): string {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("JWT_SECRET must be at least 32 characters.");
  return jwt.sign({ sub: userId }, secret, { expiresIn: "12h", issuer: "digital-wallet-api", audience: "digital-wallet-android" });
}

export function requireAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  const token = req.header("authorization")?.replace(/^Bearer\s+/i, "");
  const secret = process.env.JWT_SECRET;
  if (!token || !secret || secret.length < 32) {
    res.status(401).json({ error: "Authentication required." }); return;
  }
  try {
    const payload = jwt.verify(token, secret, { issuer: "digital-wallet-api", audience: "digital-wallet-android" }) as jwt.JwtPayload;
    if (typeof payload.sub !== "string") throw new Error("Invalid subject");
    req.userId = payload.sub;
    next();
  } catch {
    res.status(401).json({ error: "Invalid or expired session." });
  }
}