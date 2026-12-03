import { NextResponse } from "next/server";
import { after } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { checkPublicForm } from "@/lib/form-guard";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { checkResetRequestAllowed, processResetRequest, resolveResetOrigin } from "@/lib/password-reset";
import { clientIp } from "@/lib/client-ip";
import { isEmailConfigured } from "@/lib/email";
import { sendPasswordResetEmail } from "@/lib/notifications";

const schema = z.object({
  email: z.string().trim().email("כתובת אימייל לא תקינה").max(120),
  website: z.string().optional(),
  startedAt: z.number().optional(),
});

/** תשובה זהה תמיד (אימייל רשום או לא), כדי שלא ניתן יהיה לגלות אילו כתובות רשומות במערכת */
const UNAVAILABLE_ERROR = "שירות איפוס הסיסמה אינו זמין כרגע. ניתן לפנות אלינו בטלפון או בדוא\"ל ונסייע באיפוס הסיסמה.";

const GENERIC_OK = { ok: true } as const;

export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) {
    return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });
  }
  const { email, website, startedAt } = parsed.data;

  const guard = checkPublicForm(request, { form: "password-reset", honeypot: website, startedAt });
  if (!guard.ok) {
    if (guard.bot) return NextResponse.json(GENERIC_OK);
    return NextResponse.json({ error: guard.error }, { status: guard.status });
  }

  // בלי ספק מייל מוגדר אין דרך לשלוח קישור: מחזירים כשל מפורש במקום הצלחה כוזבת. התנאי זהה לכל אימייל, ולכן אינו חושף דבר
  if (!isEmailConfigured()) {
    console.error("[password-reset] email provider is not configured; cannot send reset emails");
    return NextResponse.json({ error: UNAVAILABLE_ERROR }, { status: 503 });
  }

  // תקרות IP וכלליות במסד: לפני התשובה, ובלי קשר לשאלה אם האימייל רשום
  let allowed = true;
  try {
    allowed = await checkResetRequestAllowed(prisma, clientIp(request.headers));
  } catch (error) {
    console.error("[password-reset] rate limit check failed:", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ error: "אירעה שגיאה. נסו שוב בעוד רגע." }, { status: 503 });
  }
  if (!allowed) {
    return NextResponse.json({ error: "נשלחו בקשות רבות בזמן קצר. נא לנסות שוב מאוחר יותר." }, { status: 429 });
  }

  const origin = resolveResetOrigin(request.url);
  // כל העבודה (מסד ושליחת המייל) אחרי שליחת התשובה: זמן התגובה זהה בכל המקרים. השרת ב-Render הוא תהליך Node ארוך-חיים
  after(() => processResetRequest(prisma, { email, origin, send: sendPasswordResetEmail }));
  return NextResponse.json(GENERIC_OK);
}
