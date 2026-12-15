import { Router, Response, NextFunction } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse
} from "@simplewebauthn/server";
import { pool, inTransaction } from "./db";
import { AuthRequest, requireAuth, createCustomerSession } from "./auth";

const router = Router();
const rpID = process.env.ADMIN_WEBAUTHN_RP_ID?.trim() || "digital-wallet-admin.onrender.com";
const expectedOrigin = process.env.ADMIN_WEBAUTHN_ORIGIN?.trim() || "https://digital-wallet-admin.onrender.com";
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 8, standardHeaders: true, legacyHeaders: false });
const passkeyRemovalLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 5, standardHeaders: true, legacyHeaders: false });

function adminAuth(req: AuthRequest, res: Response, next: NextFunction): void {
  void pool.query("SELECT role,account_status FROM users WHERE id=$1", [req.userId])
    .then(result => {
      const user = result.rows[0];
      if (!user || user.account_status !== "active" || !["admin", "super_admin"].includes(user.role)) {
        res.status(403).json({ error: "Active administrator access is required." }); return;
      }
      next();
    }).catch(() => res.status(503).json({ error: "Administrator access is temporarily unavailable." }));
}

function responseChallenge(credential: unknown): string | null {
  if (!credential || typeof credential !== "object") return null;
  const response = (credential as { response?: { clientDataJSON?: unknown } }).response;
  if (!response || typeof response.clientDataJSON !== "string") return null;
  try {
    const clientData = JSON.parse(Buffer.from(response.clientDataJSON, "base64url").toString("utf8"));
    return typeof clientData.challenge === "string" ? clientData.challenge : null;
  } catch { return null; }
}

async function consumeChallenge(userId: string, challenge: string, purpose: "registration" | "authentication"): Promise<boolean> {
  return inTransaction(async client => {
    const found = await client.query(
      "SELECT id FROM admin_webauthn_challenges WHERE user_id=$1 AND challenge=$2 AND purpose=$3 AND consumed_at IS NULL AND expires_at>NOW() FOR UPDATE",
      [userId, challenge, purpose]
    );
    if (!found.rowCount) return false;
    await client.query("UPDATE admin_webauthn_challenges SET consumed_at=NOW() WHERE id=$1", [found.rows[0].id]);
    return true;
  });
}

async function saveChallenge(userId: string, challenge: string, purpose: "registration" | "authentication"): Promise<void> {
  await pool.query("DELETE FROM admin_webauthn_challenges WHERE user_id=$1 AND (expires_at<NOW() OR consumed_at IS NOT NULL)", [userId]);
  await pool.query(
    "INSERT INTO admin_webauthn_challenges(user_id,challenge,purpose,expires_at) VALUES($1,$2,$3,NOW()+INTERVAL '5 minutes')",
    [userId, challenge, purpose]
  );
}

router.post("/registration/options", requireAuth, adminAuth, async (req: AuthRequest, res) => {
  try {
    const userResult = await pool.query("SELECT id,email,full_name FROM users WHERE id=$1", [req.userId]);
    if (!userResult.rowCount) { res.status(404).json({ error: "Administrator account not found." }); return; }
    const existing = await pool.query("SELECT credential_id,transports FROM admin_passkeys WHERE user_id=$1", [req.userId]);
    const options = await generateRegistrationOptions({
      rpName: "MARKPAY Admin Console",
      rpID,
      userID: Buffer.from(String(userResult.rows[0].id)),
      userName: userResult.rows[0].email,
      userDisplayName: userResult.rows[0].full_name,
      attestationType: "none",
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        residentKey: "preferred",
        userVerification: "required"
      },
      excludeCredentials: existing.rows.map(row => ({
        id: row.credential_id,
        transports: row.transports ?? []
      })),
      supportedAlgorithmIDs: [-7, -257]
    });
    await saveChallenge(String(req.userId), options.challenge, "registration");
    res.setHeader("Cache-Control", "private, no-store");
    res.json(options);
  } catch {
    res.status(503).json({ error: "Passkey registration could not be started. Try again shortly." });
  }
});

router.post("/registration/verify", requireAuth, adminAuth, async (req: AuthRequest, res) => {
  const credential = req.body?.credential;
  const challenge = responseChallenge(credential);
  if (!challenge) { res.status(400).json({ error: "Invalid passkey registration response." }); return; }
  try {
    const consumed = await consumeChallenge(String(req.userId), challenge, "registration");
    if (!consumed) { res.status(400).json({ error: "The registration request expired. Start again." }); return; }
    const verification = await verifyRegistrationResponse({
      response: credential as never,
      expectedChallenge: challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
      supportedAlgorithmIDs: [-7, -257]
    });
    if (!verification.verified || !verification.registrationInfo) {
      res.status(400).json({ error: "Passkey verification failed." }); return;
    }
    const info = verification.registrationInfo;
    const parsedName = typeof req.body?.name === "string" ? req.body.name.trim().slice(0, 80) : "";
    const name = parsedName || "Administrator passkey";
    await inTransaction(async client => {
      await client.query(
        "INSERT INTO admin_passkeys(user_id,credential_id,public_key,counter,transports,device_type,backed_up,name) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [req.userId, info.credential.id, Buffer.from(info.credential.publicKey), info.credential.counter,
          info.credential.transports ?? [], info.credentialDeviceType, info.credentialBackedUp, name]
      );
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,'admin_passkey_registered',$1,'Administrator registered a device passkey',$2)",
        [req.userId, JSON.stringify({ deviceType: info.credentialDeviceType, backedUp: info.credentialBackedUp })]
      );
    });
    res.json({ success: true });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") { res.status(409).json({ error: "This passkey is already registered." }); return; }
    res.status(400).json({ error: "Passkey registration could not be verified. Start again and retry." });
  }
});

router.get("/credentials", requireAuth, adminAuth, async (req: AuthRequest, res) => {
  const result = await pool.query(
    "SELECT id,name,device_type,backed_up,created_at,last_used_at FROM admin_passkeys WHERE user_id=$1 ORDER BY created_at DESC",
    [req.userId]
  );
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ credentials: result.rows });
});

router.delete("/credentials/:id", requireAuth, adminAuth, passkeyRemovalLimiter, async (req: AuthRequest, res) => {
  const parsed = zUuid(req.params.id);
  if (!parsed) { res.status(404).json({ error: "Passkey not found." }); return; }
  const password = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
  if (!password || password.length > 72) { res.status(400).json({ error: "Confirm your current password to remove a passkey." }); return; }
  try {
    const account = await pool.query("SELECT password_hash FROM users WHERE id=$1", [req.userId]);
    if (!account.rowCount || !(await bcrypt.compare(password, account.rows[0].password_hash))) {
      res.status(401).json({ error: "Current password is incorrect." }); return;
    }
    const removed = await inTransaction(async client => {
      const result = await client.query("DELETE FROM admin_passkeys WHERE id=$1 AND user_id=$2 RETURNING id", [parsed, req.userId]);
      if (!result.rowCount) return false;
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,'admin_passkey_removed',$1,'Administrator removed a device passkey',$2)",
        [req.userId, JSON.stringify({ credentialRecordId: parsed })]
      );
      return true;
    });
    if (!removed) { res.status(404).json({ error: "Passkey not found." }); return; }
    res.json({ success: true });
  } catch {
    res.status(503).json({ error: "Passkey could not be removed. Please try again." });
  }
});

router.post("/authentication/options", loginLimiter, async (req, res) => {
  const identifier = typeof req.body?.identifier === "string" ? req.body.identifier.trim().slice(0, 254).toLowerCase() : "";
  if (!identifier) { res.status(400).json({ error: "Enter your administrator email or phone first." }); return; }
  try {
    const user = await pool.query(
      "SELECT id FROM users WHERE (lower(email)=$1 OR phone=$1) AND role IN ('admin','super_admin') AND account_status='active'",
      [identifier]
    );
    if (!user.rowCount) { res.status(401).json({ error: "Passkey sign-in is unavailable for this account." }); return; }
    const credentials = await pool.query("SELECT credential_id,transports FROM admin_passkeys WHERE user_id=$1", [user.rows[0].id]);
    if (!credentials.rowCount) { res.status(401).json({ error: "Passkey sign-in is unavailable for this account." }); return; }
    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials: credentials.rows.map(row => ({ id: row.credential_id, transports: row.transports ?? [] })),
      userVerification: "required"
    });
    await saveChallenge(String(user.rows[0].id), options.challenge, "authentication");
    res.setHeader("Cache-Control", "private, no-store");
    res.json(options);
  } catch {
    res.status(503).json({ error: "Passkey sign-in could not be started. Try again shortly." });
  }
});

router.post("/authentication/verify", loginLimiter, async (req, res) => {
  const identifier = typeof req.body?.identifier === "string" ? req.body.identifier.trim().slice(0, 254).toLowerCase() : "";
  const credential = req.body?.credential;
  const challenge = responseChallenge(credential);
  if (!identifier || !challenge || !credential || typeof credential.id !== "string") {
    res.status(400).json({ error: "Invalid passkey sign-in response." }); return;
  }
  try {
    const user = await pool.query(
      "SELECT id,session_version FROM users WHERE (lower(email)=$1 OR phone=$1) AND role IN ('admin','super_admin') AND account_status='active'",
      [identifier]
    );
    if (!user.rowCount) { res.status(401).json({ error: "Passkey sign-in failed. Use your password instead." }); return; }
    const userId = String(user.rows[0].id);
    const consumed = await consumeChallenge(userId, challenge, "authentication");
    if (!consumed) { res.status(401).json({ error: "The passkey request expired. Start again." }); return; }
    const stored = await pool.query(
      "SELECT id,credential_id,public_key,counter,transports FROM admin_passkeys WHERE user_id=$1 AND credential_id=$2",
      [userId, credential.id]
    );
    if (!stored.rowCount) { res.status(401).json({ error: "Passkey sign-in failed. Use your password instead." }); return; }
    const passkey = stored.rows[0];
    const verification = await verifyAuthenticationResponse({
      response: credential as never,
      expectedChallenge: challenge,
      expectedOrigin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: passkey.credential_id,
        publicKey: new Uint8Array(passkey.public_key),
        counter: Number(passkey.counter),
        transports: passkey.transports ?? []
      }
    });
    if (!verification.verified) { res.status(401).json({ error: "Passkey sign-in failed. Use your password instead." }); return; }
    await inTransaction(async client => {
      const counterUpdate = await client.query(
        "UPDATE admin_passkeys SET counter=$1,last_used_at=NOW() WHERE id=$2 AND counter=$3 RETURNING id",
        [verification.authenticationInfo.newCounter, passkey.id, Number(passkey.counter)]
      );
      if (!counterUpdate.rowCount) throw new Error("Passkey counter changed during authentication.");
      await client.query(
        "INSERT INTO admin_audit_logs(actor_user_id,action,target_user_id,reason,metadata) VALUES($1,'admin_passkey_login',$1,'Administrator signed in with a passkey',$2)",
        [userId, JSON.stringify({ credentialRecordId: passkey.id })]
      );
    });
    const token = await createCustomerSession(userId, Number(user.rows[0].session_version ?? 0), "Admin Console passkey");
    res.json({ token });
  } catch {
    res.status(401).json({ error: "Passkey sign-in failed. Use your password instead." });
  }
});

function zUuid(value: unknown): string | null {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value) ? value : null;
}

export default router;
