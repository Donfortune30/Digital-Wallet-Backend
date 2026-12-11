import test from "node:test";
import assert from "node:assert/strict";
import { detectProfilePhotoMime, MAX_PROFILE_PHOTO_BYTES } from "./profilePhoto";

test("accepts JPEG, PNG and WebP signatures", () => {
  assert.equal(detectProfilePhotoMime(Buffer.from([0xff,0xd8,0xff,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00,0x00])), "image/jpeg");
  assert.equal(detectProfilePhotoMime(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00,0x00,0x00,0x00])), "image/png");
  assert.equal(detectProfilePhotoMime(Buffer.from("RIFF0000WEBP")), "image/webp");
});

test("rejects unsupported, undersized and oversized image data", () => {
  assert.equal(detectProfilePhotoMime(Buffer.from("<svg></svg>")), null);
  assert.equal(detectProfilePhotoMime(Buffer.from([0xff,0xd8,0xff])), null);
  assert.equal(detectProfilePhotoMime(Buffer.alloc(MAX_PROFILE_PHOTO_BYTES + 1)), null);
});
