import { GALLERY_ALLOWED_FORMATS, type CloudinaryAsset } from "@/lib/gallery/cloudinary";
import { MAX_IMAGE_BYTES } from "@/lib/gallery/validate-image";

/**
 * בדיקת הנכס כפי ש-Cloudinary דיווח עליו (לא כפי שהלקוח טוען).
 * Cloudinary לא אוכף מגבלת גודל לכל בקשה, ולכן הגודל נאכף כאן אחרי ההעלאה.
 * מחזיר הודעת שגיאה, או null אם התקין.
 */
export function validateUploadedAsset(asset: Pick<CloudinaryAsset, "bytes" | "format">): string | null {
  if (!asset.bytes || asset.bytes <= 0) return "הקובץ ריק";
  if (asset.bytes > MAX_IMAGE_BYTES) {
    return `הקובץ גדול מהמותר (עד ${Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))}MB)`;
  }
  if (!(GALLERY_ALLOWED_FORMATS as readonly string[]).includes(asset.format)) {
    return "הקובץ אינו תמונה תקינה (JPEG / PNG / GIF / WEBP)";
  }
  return null;
}
