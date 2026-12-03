import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { listGalleryImages, nextGallerySortOrder } from "@/lib/gallery/gallery-db";
import { deleteImageFromCloudinary, fetchCloudinaryAsset, isValidGalleryPublicId } from "@/lib/gallery/cloudinary";
import { validateUploadedAsset } from "@/lib/gallery/validate-asset";

export async function GET() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const images = await listGalleryImages();
  return NextResponse.json(images);
}

type Finalized = Awaited<ReturnType<typeof prisma.galleryImage.findUnique>>;

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "P2002";
}

/**
 * מחיקת נכס פסול מ-Cloudinary, אחרי בדיקה שאין עליו רשומה בגלריה.
 * משמשת רק לפסילה דטרמיניסטית (גודל/פורמט): בקשה מקבילה על אותו נכס תיפסל באותה דרך ולעולם לא תשמור רשומה,
 * ולכן אין מצב שהמחיקה פוגעת בתמונה שנשמרה. כשל DB לא-ודאי לא מוחק כלום (ראו POST).
 */
async function deleteOrphanAsset(publicId: string) {
  try {
    if (await prisma.galleryImage.findUnique({ where: { publicId }, select: { id: true } })) return;
    await deleteImageFromCloudinary(publicId);
  } catch (cleanupError) {
    console.error("[gallery] orphan cleanup failed:", cleanupError);
  }
}

/**
 * סיום העלאה: הקובץ כבר הועלה ישירות מהדפדפן ל-Cloudinary. כאן מאמתים מול Cloudinary (Admin API)
 * את הנכס ואת גודלו/פורמטו, ורק אז שומרים ב-DB. שום URL/metadata מהלקוח לא נשמר.
 * אידמפוטנטי: קריאה חוזרת עם אותו publicId מחזירה את הרשומה הקיימת ולא יוצרת כפילות.
 */
export async function POST(request: Request) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const body = await request.json().catch(() => null);
  const publicId = body?.publicId;
  if (!isValidGalleryPublicId(publicId)) {
    return NextResponse.json({ error: "מזהה תמונה לא תקין" }, { status: 400 });
  }
  const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 120) : null;
  const description =
    typeof body.description === "string" && body.description.trim() ? body.description.trim().slice(0, 500) : null;

  const existing: Finalized = await prisma.galleryImage.findUnique({ where: { publicId } });
  if (existing) return NextResponse.json(existing, { status: 200 });

  let asset;
  try {
    asset = await fetchCloudinaryAsset(publicId);
  } catch (error) {
    console.error("[gallery] Cloudinary verification failed:", error);
    return NextResponse.json({ error: "אימות התמונה מול האחסון נכשל. נסו שוב" }, { status: 502 });
  }
  if (!asset) {
    return NextResponse.json({ error: "הקובץ לא נמצא באחסון. יש להעלות שוב", retryUpload: true }, { status: 404 });
  }

  const invalid = validateUploadedAsset(asset);
  if (invalid) {
    await deleteOrphanAsset(publicId);
    return NextResponse.json({ error: invalid, retryUpload: true }, { status: 400 });
  }

  try {
    const sortOrder = await nextGallerySortOrder();
    const image = await prisma.galleryImage.create({
      data: { publicId, url: asset.url, width: asset.width, height: asset.height, title, description, sortOrder },
    });
    return NextResponse.json(image, { status: 201 });
  } catch (error) {
    if (isUniqueViolation(error)) {
      // בקשה מקבילה כבר שמרה את אותה תמונה — מחזירים אותה, בלי מחיקה
      const winner = await prisma.galleryImage.findUnique({ where: { publicId } });
      if (winner) return NextResponse.json(winner, { status: 200 });
    }
    // לא מוחקים מ-Cloudinary: כשל DB הוא לא-ודאי, ובקשה מקבילה על אותו publicId עשויה לשמור אותו בו-זמנית.
    // הנכס נשאר שמיש — ניסיון חוזר מהלקוח משלים רק את השמירה (בלי העלאה מחדש). במקרה הגרוע נשאר נכס יתום שקט.
    console.error(`[gallery] DB write failed after upload (asset kept, retry will finalize): ${publicId}`, error);
    return NextResponse.json({ error: "שמירת נתוני התמונה נכשלה. נסו שוב" }, { status: 500 });
  }
}
