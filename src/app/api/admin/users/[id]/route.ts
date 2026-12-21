import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { sendApprovalNotification } from "@/lib/notifications";
import { writeAudit } from "@/lib/finance/audit";
import { approvalGenderError } from "@/lib/profile";
import { isIncompleteGoogleSignup, isUnverifiedNewUser } from "@/lib/unverified-signup";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const { id } = await params;
  const body = await request.json().catch(() => null);
  const role = body?.role as "ADMIN" | "CLIENT" | undefined;
  const status = body?.status as "PENDING" | "APPROVED" | "BLOCKED" | undefined;

  const gender = body?.gender as "MALE" | "FEMALE" | undefined;

  if (role === undefined && status === undefined && gender === undefined) {
    return NextResponse.json({ error: "אין נתונים לעדכון" }, { status: 400 });
  }
  if (role !== undefined && role !== "ADMIN" && role !== "CLIENT") {
    return NextResponse.json({ error: "תפקיד לא תקין" }, { status: 400 });
  }
  if (status !== undefined && !["PENDING", "APPROVED", "BLOCKED"].includes(status)) {
    return NextResponse.json({ error: "סטטוס לא תקין" }, { status: 400 });
  }
  if (gender !== undefined && gender !== "MALE" && gender !== "FEMALE") {
    return NextResponse.json({ error: "מגדר לא תקין" }, { status: 400 });
  }
  if (id === session.user.id && (role === "CLIENT" || status === "BLOCKED")) {
    return NextResponse.json({ error: "לא ניתן לבצע פעולה זו על החשבון של עצמך" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({
    where: { id },
    select: { status: true, name: true, firstName: true, lastName: true, email: true, phone: true, idNumber: true, adultDeclaredAt: true, role: true, gender: true, emailVerifiedAt: true, signupPending: true, passwordHash: true, createdAt: true, _count: { select: { oauthAccounts: true } } },
  });
  if (!existing) return NextResponse.json({ error: "משתמש לא נמצא" }, { status: 404 });

  // משתמש שטרם השלים הרשמה (פרטי חובה ב-Google, או אימות המייל) אינו ניתן לאישור, גם אם הבקשה הגיעה שלא דרך הממשק (עוקף-ממשק)
  if (status === "APPROVED" && existing.status !== "APPROVED") {
    const subject = { ...existing, hasGoogleAccount: (existing._count?.oauthAccounts ?? 0) > 0 };
    if (isIncompleteGoogleSignup(subject)) {
      return NextResponse.json({ error: "לא ניתן לאשר משתמש שטרם השלים את ההרשמה" }, { status: 409 });
    }
    if (isUnverifiedNewUser(subject)) {
      return NextResponse.json({ error: "לא ניתן לאשר משתמש שטרם אימת את כתובת המייל" }, { status: 409 });
    }
  }

  // אישור (כולל ביטול חסימה) מחייב מגדר מוגדר, גם אם הבקשה הגיעה שלא דרך הממשק
  if (status === "APPROVED" && existing.status !== "APPROVED") {
    const genderError = approvalGenderError({ role: role ?? existing.role, existingGender: existing.gender, incomingGender: gender });
    if (genderError) return NextResponse.json({ error: genderError }, { status: 400 });
  }

  // שינוי סטטוס שנוגע בחסימה (כניסה ל-BLOCKED או יציאה ממנה) נרשם ביומן הביקורת הכספי באותה טרנזקציה, בדיוק כמו בחסימה
  // דרך הניהול הכספי. אין כתיבה כשהסטטוס לא השתנה בפועל, ולכן שליחה חוזרת של אותה בקשה לא יוצרת רשומה כפולה
  // שינוי תפקיד או כניסה לחסימה מבטלים מיד את כל ה-Sessions הקיימים של המשתמש (sessionVersion). אישור/שינוי מגדר אינם מנתקים
  const revokeSessions = (role !== undefined && role !== existing.role) || (status === "BLOCKED" && existing.status !== "BLOCKED");
  const blockChange = status !== undefined && status !== existing.status && (status === "BLOCKED" || existing.status === "BLOCKED");
  const user = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id },
      data: {
        ...(role !== undefined && { role }),
        ...(status !== undefined && { status }),
        ...(gender !== undefined && { gender }),
        ...(revokeSessions && { sessionVersion: { increment: 1 } }),
      },
      select: { id: true, name: true, email: true, phone: true, role: true, status: true, gender: true },
    });
    // פעולות ניהול רגישות נרשמות ביומן הביקורת (נוספות בלבד), באותה טרנזקציה. בלי סיסמאות, טוקנים או פרטי קשר
    if (role !== undefined && role !== existing.role) {
      await writeAudit(tx, {
        action: "USER_ROLE_CHANGED",
        adminId: session.user.id,
        userId: id,
        entityType: "User",
        entityId: id,
        outcome: "ok",
        reason: "admin_users_screen",
        before: { role: existing.role },
        after: { role, sessionsRevoked: true },
      });
    }
    if (status === "APPROVED" && existing.status !== "APPROVED" && existing.status !== "BLOCKED") {
      await writeAudit(tx, { action: "USER_APPROVED", adminId: session.user.id, userId: id, entityType: "User", entityId: id, outcome: "ok", reason: "admin_users_screen", before: { status: existing.status }, after: { status } });
    }
    if (blockChange) {
      await writeAudit(tx, {
        action: status === "BLOCKED" ? "CUSTOMER_BLOCKED" : "CUSTOMER_UNBLOCKED",
        adminId: session.user.id,
        userId: id,
        entityType: "User",
        entityId: id,
        outcome: "ok",
        reason: "admin_users_screen",
        before: { status: existing.status },
        after: { status },
      });
    }
    return updated;
  });

  if (status === "APPROVED" && existing.status !== "APPROVED") {
    try {
      await sendApprovalNotification(user);
    } catch (err) {
      console.error("[admin/users] failed to send approval notification", err);
    }
  }

  return NextResponse.json(user);
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });

  const { id } = await params;

  if (id === session.user.id) {
    return NextResponse.json({ error: "לא ניתן למחוק את החשבון של עצמך" }, { status: 400 });
  }

  const existing = await prisma.user.findUnique({ where: { id }, select: { id: true } });
  if (!existing) return NextResponse.json({ error: "משתמש לא נמצא" }, { status: 404 });

  const before = await prisma.user.findUnique({ where: { id }, select: { role: true, status: true } });
  await prisma.$transaction(async (tx) => {
    await tx.user.delete({ where: { id } });
    await writeAudit(tx, { action: "USER_DELETED", adminId: session.user.id, userId: id, entityType: "User", entityId: id, outcome: "ok", reason: "admin_users_screen", before: before ? { role: before.role, status: before.status } : null });
  });

  return NextResponse.json({ ok: true });
}
