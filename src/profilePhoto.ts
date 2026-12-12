export const MAX_PROFILE_PHOTO_BYTES = 2 * 1024 * 1024;

export function detectProfilePhotoMime(data: Buffer): string | null {
  if (data.length < 12 || data.length > MAX_PROFILE_PHOTO_BYTES) return null;

  const isJpeg = data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  if (isJpeg) return "image/jpeg";

  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (data.subarray(0, 8).equals(pngSignature)) return "image/png";

  const isWebp = data.toString("ascii", 0, 4) === "RIFF" &&
    data.toString("ascii", 8, 12) === "WEBP";
  if (isWebp) return "image/webp";

  return null;
}
