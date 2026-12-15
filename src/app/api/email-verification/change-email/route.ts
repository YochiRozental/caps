import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { clientIp } from "@/lib/client-ip";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { isLoginAllowed, recordLoginFailure } from "@/lib/login-throttle";
import { verifyPassword } from "@/lib/password";
import { normalizeEmail } from "@/lib/email-verification";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { isEmailConfigured } from "@/lib/email";
import { COOLING_OFF_MESSAGE, isCoolingOff } from "@/lib/phone-reset";
import { mustVerifyEmail } from "@/lib/email-verification-policy";

const schema = z.object({
  email: z.string().trim().email().max(120),
  newEmail: z.string().trim().email("כתובת אימייל לא תקינה").max(120),
  password: z.string().min(1).max(200),
});

/**
 * תיקון כתובת מייל שגויה לפני האימות. חובה להוכיח את הסיסמה של החשבון (שאינו מאומת עדיין), והכתובת הנוכחית אינה משתנה עד שהכתובת
 * החדשה מאומתת בקוד שנשלח אליה: כתובת חדשה = אימות מחדש. מוגבל באותן תקרות כמו התחברות (כשלון סיסמה נספר).
 */
export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });
  if (!isEmailConfigured()) return NextResponse.json({ error: "שליחת הקוד אינה זמינה כרגע. נסו שוב מאוחר יותר." }, { status: 503 });

  const email = normalizeEmail(parsed.data.email);
  const newEmail = normalizeEmail(parsed.data.newEmail);
  const ip = clientIp(request.headers);
  const generic = NextResponse.json({ error: "הפרטים שגויים" }, { status: 400 });

  if (!(await isLoginAllowed(prisma, email, ip))) return NextResponse.json({ error: "בוצעו ניסיונות רבים מדי. נא לנסות שוב מאוחר יותר." }, { status: 429 });
  const user = await prisma.user.findUnique({ where: { email } });
  const valid = await verifyPassword(parsed.data.password, user?.passwordHash);
  if (!user || !valid || !mustVerifyEmail(user)) {
    if (!user || !valid) await recordLoginFailure(prisma, email, ip);
    return generic;
  }
  if (isCoolingOff(user)) return NextResponse.json({ error: COOLING_OFF_MESSAGE, code: "COOLING_OFF" }, { status: 403 });
  if (newEmail === email) return NextResponse.json({ ok: true, email: newEmail });

  // הכתובת החדשה תפוסה: מי שהוכיח את הסיסמה רשאי לדעת ("הכתובת כבר בשימוש"), בניגוד לבקשה אנונימית
  if (await prisma.user.findUnique({ where: { email: newEmail }, select: { id: true } })) {
    return NextResponse.json({ error: "כתובת האימייל כבר רשומה במערכת" }, { status: 409 });
  }
  const sent = await sendVerificationCode(prisma, { userId: user.id, email: newEmail, ip });
  if (sent.outcome === "send_failed") return NextResponse.json({ error: "לא הצלחנו לשלוח את הקוד. נא לנסות שוב בעוד מספר דקות." }, { status: 503 });
  if (sent.outcome === "limited") return NextResponse.json({ error: "נשלחו בקשות רבות. נא לנסות שוב מאוחר יותר." }, { status: 429 });
  return NextResponse.json({ ok: true, email: newEmail, retryAfterSeconds: sent.outcome === "cooldown" ? sent.retryAfterSeconds : 60 });
}
