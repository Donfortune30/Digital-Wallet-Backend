import test from "node:test";
import assert from "node:assert/strict";
import { decryptKycDocument, detectKycDocumentMime, encryptKycDocument } from "./kycDocuments";

const originalKey = process.env.KYC_DOCUMENT_ENCRYPTION_KEY;
const testKey = Buffer.alloc(32, 7).toString("base64");

test.afterEach(() => {
  if (originalKey === undefined) delete process.env.KYC_DOCUMENT_ENCRYPTION_KEY;
  else process.env.KYC_DOCUMENT_ENCRYPTION_KEY = originalKey;
});

test("detects supported document signatures", () => {
  assert.equal(detectKycDocumentMime(Buffer.concat([Buffer.from("%PDF-1.7"), Buffer.alloc(20)])), "application/pdf");
  assert.equal(detectKycDocumentMime(Buffer.concat([Buffer.from([0xff,0xd8,0xff]), Buffer.alloc(20)])), "image/jpeg");
  assert.equal(detectKycDocumentMime(Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.alloc(20)])), "image/png");
  assert.equal(detectKycDocumentMime(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(20)])), "image/webp");
  assert.equal(detectKycDocumentMime(Buffer.from("not a document")), null);
});

test("encrypts and decrypts with authenticated AES-256-GCM", () => {
  process.env.KYC_DOCUMENT_ENCRYPTION_KEY = testKey;
  const source = Buffer.concat([Buffer.from("%PDF-1.7"), Buffer.alloc(20, 4)]);
  const encrypted = encryptKycDocument(source, "application/pdf");
  assert.equal(encrypted.ciphertext.equals(source), false);
  assert.equal(decryptKycDocument(encrypted.ciphertext, encrypted.nonce, encrypted.authTag).equals(source), true);
  const tampered = Buffer.from(encrypted.ciphertext);
  tampered[0] = (tampered[0] ?? 0) ^ 1;
  assert.throws(() => decryptKycDocument(tampered, encrypted.nonce, encrypted.authTag));
});

test("fails closed when the encryption key is absent", () => {
  delete process.env.KYC_DOCUMENT_ENCRYPTION_KEY;
  assert.throws(() => encryptKycDocument(Buffer.alloc(20), "application/pdf"));
});
