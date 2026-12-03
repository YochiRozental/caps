import crypto from "node:crypto";

const GALLERY_FOLDER = "clinics-gallery";

/** תחילית ה-public_id של כל תמונות הגלריה. נקבעת בשרת בלבד */
export const GALLERY_PUBLIC_ID_PREFIX = `${GALLERY_FOLDER}/`;
/** public_id תקין שהשרת מנפיק: תיקיית הגלריה + 32 תווי hex אקראיים */
const GALLERY_PUBLIC_ID_RE = /^clinics-gallery\/[a-f0-9]{32}$/;
/** הפורמטים ש-Cloudinary יאכוף בהעלאה (allowed_formats חתום) */
export const GALLERY_ALLOWED_FORMATS = ["jpg", "png", "gif", "webp"] as const;

function getConfig() {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    throw new Error(
      "Cloudinary לא מוגדר: חסרים משתני הסביבה CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET",
    );
  }
  return { cloudName, apiKey, apiSecret };
}

/** חתימת Cloudinary: SHA-1 על פרמטרים ממוינים לפי מפתח (key=value&...) עם api_secret בסוף. לעולם לא כולל file/api_key/cloud_name/signature עצמם */
export function signCloudinaryParams(params: Record<string, string | number>, apiSecret: string): string {
  const toSign = Object.keys(params)
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");
  return crypto.createHash("sha1").update(toSign + apiSecret).digest("hex");
}

export function isValidGalleryPublicId(publicId: unknown): publicId is string {
  return typeof publicId === "string" && GALLERY_PUBLIC_ID_RE.test(publicId);
}

export function newGalleryPublicId(): string {
  return `${GALLERY_PUBLIC_ID_PREFIX}${crypto.randomBytes(16).toString("hex")}`;
}

export type GalleryUploadSignature = {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  publicId: string;
  allowedFormats: string;
  overwrite: "false";
  signature: string;
};

/**
 * חתימה להעלאה ישירה מהדפדפן. ה-public_id נוצר כאן (אקראי) ו-overwrite=false חתום,
 * כך שהלקוח לא יכול לבחור מזהה ולא לדרוס נכס קיים. תוכן התמונה לא עובר בשרת.
 */
export function createGalleryUploadSignature(): GalleryUploadSignature {
  const { cloudName, apiKey, apiSecret } = getConfig();
  const timestamp = Math.floor(Date.now() / 1000);
  const publicId = newGalleryPublicId();
  const allowedFormats = GALLERY_ALLOWED_FORMATS.join(",");
  const signature = signCloudinaryParams(
    { allowed_formats: allowedFormats, overwrite: "false", public_id: publicId, timestamp },
    apiSecret,
  );
  return { cloudName, apiKey, timestamp, publicId, allowedFormats, overwrite: "false", signature };
}

export type CloudinaryAsset = {
  publicId: string;
  url: string;
  width: number | null;
  height: number | null;
  bytes: number;
  format: string;
};

/** שולף את הנכס מ-Cloudinary (Admin API) — מקור האמת לגודל/פורמט/URL. null אם לא קיים */
export async function fetchCloudinaryAsset(publicId: string): Promise<CloudinaryAsset | null> {
  if (!isValidGalleryPublicId(publicId)) throw new Error("public_id לא תקין");
  const { cloudName, apiKey, apiSecret } = getConfig();
  const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString("base64");
  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/resources/image/upload/${publicId}`, {
    headers: { Authorization: `Basic ${auth}` },
    cache: "no-store",
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`שליפת נכס מ-Cloudinary נכשלה (${res.status}): ${detail.slice(0, 300)}`);
  }
  const data = await res.json();
  return {
    publicId: data.public_id,
    url: data.secure_url,
    width: typeof data.width === "number" ? data.width : null,
    height: typeof data.height === "number" ? data.height : null,
    bytes: typeof data.bytes === "number" ? data.bytes : 0,
    format: typeof data.format === "string" ? data.format.toLowerCase() : "",
  };
}

/** מחיקה מ-Cloudinary. "not found" נחשבת הצלחה (אידמפוטנטית) כדי לאפשר ניקוי שורות יתומות בבסיס הנתונים */
export async function deleteImageFromCloudinary(publicId: string): Promise<void> {
  const { cloudName, apiKey, apiSecret } = getConfig();
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams({ public_id: publicId, timestamp }, apiSecret);

  const form = new FormData();
  form.append("public_id", publicId);
  form.append("api_key", apiKey);
  form.append("timestamp", String(timestamp));
  form.append("signature", signature);

  const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`, {
    method: "POST",
    body: form,
  });

  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`מחיקה מ-Cloudinary נכשלה (${res.status}): ${detail.slice(0, 300)}`);
  }

  const data = await res.json();
  if (data.result !== "ok" && data.result !== "not found") {
    throw new Error(`מחיקה מ-Cloudinary החזירה תוצאה לא צפויה: ${data.result}`);
  }
}
