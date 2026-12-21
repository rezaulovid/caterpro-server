import { Buffer } from "node:buffer";
import { z } from "zod";

/** Largest decoded profile photo accepted from the browser (300 KB). */
export const PROFILE_IMAGE_MAX_BYTES = 300 * 1024;
/** Base64 inflates bytes by ~33%; keep the data URL well below the 1 MB JSON limit. */
export const PROFILE_IMAGE_MAX_DATA_URL_LENGTH = 420_000;

const IMAGE_DATA_URL_PATTERN =
  /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
/** `IEND` chunk type followed by its fixed CRC; always the last 8 bytes. */
const PNG_IEND = Buffer.from([0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
const WEBP_CHUNKS = new Set(["VP8 ", "VP8L", "VP8X"]);

/**
 * Structural checks for each accepted raster format. Beyond the leading magic
 * bytes, a payload must carry the minimum structure of a real image (a PNG
 * IHDR + IEND, a JPEG EOI terminator, a WebP VP8 chunk) so a degenerate blob
 * that merely starts with the right bytes is never stored as a photo.
 */
const SIGNATURES: Record<string, (bytes: Buffer) => boolean> = {
  png: (bytes) =>
    // 8-byte signature + IHDR chunk (25 bytes) + IEND chunk (12 bytes minimum).
    bytes.length >= 45 &&
    bytes.subarray(0, 8).equals(PNG_SIGNATURE) &&
    bytes.subarray(12, 16).toString("ascii") === "IHDR" &&
    bytes.subarray(bytes.length - 8).equals(PNG_IEND),
  jpeg: (bytes) =>
    bytes.length >= 64 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    // The first marker after SOI is an APPn/DQT/SOF/COM segment (>= 0xC0).
    bytes[3]! >= 0xc0 &&
    bytes[bytes.length - 2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9,
  webp: (bytes) =>
    bytes.length >= 20 &&
    bytes.subarray(0, 4).toString("ascii") === "RIFF" &&
    bytes.subarray(8, 12).toString("ascii") === "WEBP" &&
    WEBP_CHUNKS.has(bytes.subarray(12, 16).toString("ascii")),
};

/**
 * Accepts either the existing hosted image URL/site path convention or an
 * inline base64 avatar produced by the profile photo picker. Inline images are
 * strictly bounded and checked against their magic bytes so the field can
 * never be used to store arbitrary content in the user document.
 */
export function isValidProfileImageValue(value: string): boolean {
  if (value === "") return true;

  if (!/^data:/i.test(value)) {
    return (
      value.length <= 2048 &&
      (/^https?:\/\//i.test(value) || value.startsWith("/"))
    );
  }

  const match = IMAGE_DATA_URL_PATTERN.exec(value);
  if (!match) return false;

  const format = match[1];
  const payload = match[2];
  if (!format || !payload) return false;

  const signature = SIGNATURES[format];
  if (!signature) return false;

  const bytes = Buffer.from(payload, "base64");
  if (bytes.length === 0 || bytes.length > PROFILE_IMAGE_MAX_BYTES) return false;

  return signature(bytes);
}

export const profileImageSchema = z
  .string()
  .trim()
  .max(
    PROFILE_IMAGE_MAX_DATA_URL_LENGTH,
    "Profile image is too large. Choose an image under 2 MB."
  )
  .refine(
    isValidProfileImageValue,
    "Enter a valid image URL or upload a PNG, JPEG or WebP image up to 300 KB."
  );

export const businessImageSchema = z
  .string()
  .trim()
  .max(
    PROFILE_IMAGE_MAX_DATA_URL_LENGTH,
    "Business image is too large. Choose an image under 2 MB."
  )
  .refine(
    isValidProfileImageValue,
    "Enter a valid image URL or upload a PNG, JPEG or WebP image up to 300 KB."
  );

/** Allows clearing the phone (empty string) or a 7–15 digit number. */
function isValidPhone(value: string): boolean {
  if (!value) return true;

  const digits = value.replace(/\D/g, "");
  return (
    /^\+?[0-9][0-9\s().-]*$/.test(value) &&
    digits.length >= 7 &&
    digits.length <= 15
  );
}

export const updateProfileSchema = z.object({
  name: z.string().trim().min(2, "Name is required.").max(120).optional(),
  image: profileImageSchema.optional(),
  phone: z
    .string()
    .trim()
    .max(40)
    .refine(isValidPhone, "Enter a valid phone number (7–15 digits).")
    .optional(),
  address: z.string().trim().max(300).optional(),

  // Manager business fields (ignored for non-managers).
  businessName: z.string().trim().min(2).max(160).optional(),
  businessDescription: z.string().trim().max(2000).optional(),
  contactNumber: z.string().trim().max(40).optional(),
  businessAddress: z.string().trim().max(300).optional(),
  businessImage: businessImageSchema.optional(),
});
