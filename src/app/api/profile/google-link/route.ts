import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { allowVerifyAttempt, verifyCode } from "@/lib/email-verification";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { clientIp } from "@/lib/client-ip";
import { GOOGLE_LINK_COOKIE, GOOGLE_PROVIDER, LINK_INTENT_MAX_AGE_SECONDS, createLinkIntent } from "@/lib/google-auth";

const schema = z.object({ password: z.string().min(1, "יש להזין את הסיסמה"), code: z.string().trim().max(10).optional() });

/**
 * שלב 1 בקישור חשבון Google לחשבון קיים: הוכחת בעלות (session מחובר + סיסמת האתר + קוד שנשלח לכתובת
 * המאומתת שכבר בחשבון, לעולם לא לכתובת שנמסרה בבקשה) ואז cookie חתום וקצר-חיים
 * שמאפשר ל-callback של Google לקשר את החשבון שייבחר למשתמש הזה בלבד. אין קישור לחשבון מנהל.
 */
export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "יש להתחבר" }, { status: 401 });

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, role: true, email: true, emailVerifiedAt: true, passwordHash: true, mustChangePassword: true, oauthAccounts: { where: { provider: GOOGLE_PROVIDER }, select: { id: true } } },
  });
  if (!user || user.role !== "CLIENT" || user.mustChangePassword) {
    return NextResponse.json({ error: "לא ניתן לקשר חשבון Google לחשבון זה" }, { status: 403 });
  }
  if (user.oauthAccounts.length > 0) return NextResponse.json({ error: "חשבון Google כבר מקושר" }, { status: 409 });
  if (!(await verifyPassword(parsed.data.password, user.passwordHash))) {
    return NextResponse.json({ error: "הסיסמה שגויה" }, { status: 400 });
  }

  if (!user.email || !user.emailVerifiedAt) {
    return NextResponse.json({ error: "לקישור חשבון Google נדרשת כתובת מייל מאומתת בחשבון. יש לפנות להנהלה." }, { status: 403 });
  }
  const ip = clientIp(request.headers);
  if (!parsed.data.code) {
    const sent = await sendVerificationCode(prisma, { userId: user.id, email: user.email, ip, purpose: "GOOGLE_LINK", channel: "google" });
    if (sent.outcome === "send_failed") return NextResponse.json({ error: "לא הצלחנו לשלוח את הקוד. נא לנסות שוב בעוד מספר דקות." }, { status: 503 });
    if (sent.outcome === "limited" || sent.outcome === "skipped") return NextResponse.json({ error: "נשלחו בקשות רבות. נא לנסות שוב מאוחר יותר." }, { status: 429 });
    // cooldown: קוד שנשלח לפני פחות מדקה עדיין תקף
    return NextResponse.json({ ok: true, codeRequired: true });
  }
  if (!(await allowVerifyAttempt(prisma, user.email, ip))) return NextResponse.json({ error: "בוצעו ניסיונות רבים מדי. נא לנסות שוב מאוחר יותר." }, { status: 429 });
  const verified = await verifyCode(prisma, { email: user.email, code: parsed.data.code, purpose: "GOOGLE_LINK" });
  if (!verified.ok || verified.userId !== user.id) return NextResponse.json({ error: "הקוד שגוי או שפג תוקפו" }, { status: 400 });

  const response = NextResponse.json({ ok: true });
  response.cookies.set(GOOGLE_LINK_COOKIE, createLinkIntent(user.id), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: LINK_INTENT_MAX_AGE_SECONDS,
  });
  return response;
}
