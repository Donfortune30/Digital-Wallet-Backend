import crypto from "node:crypto";

export const MAX_KYC_DOCUMENT_BYTES = 5 * 1024 * 1024;

export type KycDocumentMime = "application/pdf" | "image/jpeg" | "image/png" | "image/webp";

export interface EncryptedKycDocument {
  ciphertext: Buffer;
  nonce: Buffer;
  authTag: Buffer;
  mimeType: KycDocumentMime;
  sizeBytes: number;
}

function encryptionKey(): Buffer {
  const configured = process.env.KYC_DOCUMENT_ENCRYPTION_KEY ?? "";
  let key: Buffer;
  try { key = Buffer.from(configured, "base64"); } catch { key = Buffer.alloc(0); }
  if (key.length !== 32 || key.toString("base64").replace(/=+$/, "") !== configured.replace(/=+$/, "")) {
    throw new Error("KYC_DOCUMENT_ENCRYPTION_KEY must be a base64-encoded 32-byte key.");
  }
  return key;
}

export function detectKycDocumentMime(data: Buffer): KycDocumentMime | null {
  if (data.length < 16 || data.length > MAX_KYC_DOCUMENT_BYTES) return null;
  if (data.subarray(0, 5).toString("ascii") === "%PDF-") return "application/pdf";
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return "image/png";
  if (data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

export function encryptKycDocument(data: Buffer, mimeType: KycDocumentMime): EncryptedKycDocument {
  const nonce = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), nonce);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return { ciphertext, nonce, authTag: cipher.getAuthTag(), mimeType, sizeBytes: data.length };
}

export function decryptKycDocument(ciphertext: Buffer, nonce: Buffer, authTag: Buffer): Buffer {
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), nonce);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
