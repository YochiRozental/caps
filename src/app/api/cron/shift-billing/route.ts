import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runShiftMaintenance } from "@/lib/shifts/maintenance";
import { gateProvider } from "@/lib/shifts/http";

/**
 * נקודת הכניסה לריצת תחזוקת המשמרות היומית (Render Cron; אידמפוטנטית ולכן הרצה חוזרת/כפולה בטוחה). אינה גובה דבר: נותנת
 * שעות חלופיות שטרם ניתנו ומעדכנת סטטוס של משמרות שהסתיימו. שם הנתיב נשאר כפי שהוגדר ב-Render. מוגנת בסוד נפרד
 * (CRON_SECRET, לפחות 24 תווים) שנשלח ב-Authorization: Bearer ומושווה בזמן קבוע. בלי שער פתוח או בלי סוד: 404.
 */
const MIN_SECRET_LENGTH = 24;

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function POST(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!gateProvider() || !secret || secret.length < MIN_SECRET_LENGTH) return NextResponse.json({ error: "לא נמצא" }, { status: 404 });

  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  // השוואת hash בזמן קבוע: גם אורך הסוד אינו נחשף
  if (!timingSafeEqual(digest(presented), digest(secret))) return NextResponse.json({ error: "אין הרשאה" }, { status: 401 });

  try {
    return NextResponse.json(await runShiftMaintenance({ trigger: "cron" }));
  } catch (err) {
    console.error("[cron] shift maintenance failed", err instanceof Error ? err.name : "unknown");
    return NextResponse.json({ error: "הריצה נכשלה" }, { status: 500 });
  }
}
