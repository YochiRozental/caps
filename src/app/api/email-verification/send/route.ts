import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { clientIp } from "@/lib/client-ip";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { normalizeEmail } from "@/lib/email-verification";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { isEmailConfigured } from "@/lib/email";
import { mustVerifyEmail } from "@/lib/email-verification-policy";

const schema = z.object({ email: z.string().trim().email().max(120) });

/**
 * שליחה חוזרת של קוד אימות. התשובה אחידה (גם לכתובת לא רשומה / כבר מאומתת / מעל התקרה), כדי לא לחשוף אילו כתובות רשומות.
 * ההגנות: המתנה של 60 שניות בין שליחות, תקרה לכל כתובת, לכל IP ותקרה כללית (במסד). המייל נשלח רק לכתובת הרשומה של המשתמש
 * הממתין לאימות, כך שהבקשה אינה יכולה לגרום לשליחה לכתובת שרירותית.
 */
export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "כתובת אימייל לא תקינה" }, { status: 400 });
  if (!isEmailConfigured()) return NextResponse.json({ error: "שליחת הקוד אינה זמינה כרגע. נסו שוב מאוחר יותר." }, { status: 503 });

  const email = normalizeEmail(parsed.data.email);
  const ip = clientIp(request.headers);
  const user = await prisma.user.findUnique({
    where: { email },
    select: { id: true, role: true, email: true, emailVerifiedAt: true, signupPending: true },
  });

  let retryAfterSeconds = 60;
  if (user && mustVerifyEmail(user)) {
    const sent = await sendVerificationCode(prisma, { userId: user.id, email, ip });
    if (sent.outcome === "cooldown") retryAfterSeconds = sent.retryAfterSeconds;
    if (sent.outcome === "send_failed") return NextResponse.json({ error: "לא הצלחנו לשלוח את הקוד. נא לנסות שוב בעוד מספר דקות." }, { status: 503 });
  }
  return NextResponse.json({ ok: true, retryAfterSeconds });
}
