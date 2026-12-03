import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { createGalleryUploadSignature } from "@/lib/gallery/cloudinary";
import { MAX_IMAGE_BYTES } from "@/lib/gallery/validate-image";

const ALLOWED_MIME = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"]);

/** מנפיק חתימת העלאה חד-פעמית ל-Cloudinary. גודל וסוג כאן הם בדיקה מוקדמת בלבד; האכיפה האמיתית ב-POST /api/admin/gallery */
export async function POST(request: Request) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const body = await request.json().catch(() => null);
  const size = body?.size;
  const type = body?.type;
  if (typeof size !== "number" || !Number.isFinite(size) || size <= 0) {
    return NextResponse.json({ error: "הקובץ ריק" }, { status: 400 });
  }
  if (size > MAX_IMAGE_BYTES) {
    return NextResponse.json(
      { error: `הקובץ גדול מהמותר (עד ${Math.floor(MAX_IMAGE_BYTES / (1024 * 1024))}MB)` },
      { status: 400 },
    );
  }
  if (typeof type !== "string" || !ALLOWED_MIME.has(type)) {
    return NextResponse.json({ error: "הקובץ אינו תמונה תקינה (JPEG / PNG / GIF / WEBP)" }, { status: 400 });
  }

  try {
    return NextResponse.json(createGalleryUploadSignature(), { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[gallery] signing failed:", error);
    return NextResponse.json({ error: "אחסון התמונות אינו מוגדר" }, { status: 500 });
  }
}
