import test from "node:test";
import assert from "node:assert/strict";
import { decryptBeneficiary, encryptBeneficiary } from "./beneficiaries";

const original = process.env.KYC_DOCUMENT_ENCRYPTION_KEY;
process.env.KYC_DOCUMENT_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

test("encrypts beneficiary account and account name with user-bound authenticated encryption", () => {
  const encrypted = encryptBeneficiary("user-a", "0123456789", "TEST CUSTOMER");
  assert.equal(encrypted.ciphertext.includes(Buffer.from("0123456789")), false);
  assert.deepEqual(
    decryptBeneficiary("user-a", encrypted.ciphertext, encrypted.nonce, encrypted.authTag),
    { accountNumber: "0123456789", accountName: "TEST CUSTOMER" }
  );
  assert.throws(() => decryptBeneficiary("user-b", encrypted.ciphertext, encrypted.nonce, encrypted.authTag));
});

test("fingerprint is deterministic per user and differs across users", () => {
  const first = encryptBeneficiary("user-a", "0123456789", "TEST CUSTOMER");
  const again = encryptBeneficiary("user-a", "0123456789", "TEST CUSTOMER");
  const otherUser = encryptBeneficiary("user-b", "0123456789", "TEST CUSTOMER");
  assert.equal(first.fingerprint, again.fingerprint);
  assert.notEqual(first.fingerprint, otherUser.fingerprint);
});

test.after(() => {
  if (original === undefined) delete process.env.KYC_DOCUMENT_ENCRYPTION_KEY;
  else process.env.KYC_DOCUMENT_ENCRYPTION_KEY = original;
});
