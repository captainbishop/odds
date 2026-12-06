import sharp from "sharp";
import { maxImageBytes } from "./social-media.ts";

export async function normalizeSocialImage(value: unknown, avatar: boolean): Promise<Uint8Array | null> {
  if (typeof value !== "string" || value.length > Math.ceil(maxImageBytes / 3) * 4 + 32) return null;
  const encoded = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!encoded || encoded[2].length % 4 !== 0) return null;
  const input = Buffer.from(encoded[2], "base64");
  if (!input.length || input.length > maxImageBytes) return null;
  try {
    const image = sharp(input, { limitInputPixels: 16_000_000, failOn: "warning" });
    const { format, pages } = await image.metadata();
    if (format !== encoded[1] || (pages ?? 1) !== 1) return null;
    image.rotate().resize(avatar ? { width: 256, height: 256, fit: "cover" }
      : { width: 1440, height: 1440, fit: "inside", withoutEnlargement: true });
    let normalized = await image.webp({ quality: 82 }).toBuffer();
    if (normalized.length > maxImageBytes) normalized = await image.webp({ quality: 60 }).toBuffer();
    return normalized.length <= maxImageBytes ? Uint8Array.from(normalized) : null;
  } catch { return null; }
}
