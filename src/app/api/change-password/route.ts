import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { hashPassword, verifyPassword } from "@/lib/password";
import { newPasswordSchema, passwordPolicyError } from "@/lib/password-policy";
import { clientIp } from "@/lib/client-ip";
import { isLoginAllowed, recordLoginFailure, recordLoginSuccess } from "@/lib/login-throttle";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";

const schema = z.object({
  currentPassword: z.string().min(1, "יש להזין את הסיסמה הזמנית"),
  newPassword: newPasswordSchema,
});

export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  const session = await auth();
  if (!session?.user) return NextResponse.json({ error: "יש להתחבר" }, { status: 401 });

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });
  }
  const { currentPassword, newPassword } = parsed.data;

  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  // הגבלת ניסיונות על הסיסמה הנוכחית: Session גנוב אינו מאפשר לנחש אותה ללא הגבלה (אותן תקרות כמו התחברות)
  const ip = clientIp(request.headers);
  if (user?.email && !(await isLoginAllowed(prisma, user.email, ip))) {
    return NextResponse.json({ error: "בוצעו ניסיונות רבים מדי. נא לנסות שוב מאוחר יותר." }, { status: 429 });
  }
  if (!user || !(await verifyPassword(currentPassword, user.passwordHash))) {
    if (user?.email) await recordLoginFailure(prisma, user.email, ip);
    return NextResponse.json({ error: "הסיסמה הנוכחית שגויה" }, { status: 400 });
  }
  if (user.email) await recordLoginSuccess(prisma, user.email, ip);
  const policyError = passwordPolicyError(newPassword, { email: user.email, role: user.role });
  if (policyError) return NextResponse.json({ error: policyError }, { status: 400 });
  if (currentPassword === newPassword) {
    return NextResponse.json({ error: "הסיסמה החדשה חייבת להיות שונה מהזמנית" }, { status: 400 });
  }

  await prisma.user.update({
    where: { id: user.id },
    // העלאת sessionVersion מבטלת את כל ה-Sessions הקיימים (גם של מי שגנב עוגייה): המשתמש מתחבר מחדש עם הסיסמה החדשה
    data: { passwordHash: await hashPassword(newPassword), mustChangePassword: false, sessionVersion: { increment: 1 } },
  });
  return NextResponse.json({ ok: true });
}
