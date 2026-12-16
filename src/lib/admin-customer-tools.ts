import { randomInt } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { passwordPolicyError } from "@/lib/password-policy";
import { writeAudit } from "@/lib/finance/audit";
import { findIdentityConflict, normalizeIdNumber, normalizePhone, profileFieldSchemas as fields } from "@/lib/profile";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { normalizeEmail, verifyCode } from "@/lib/email-verification";
import { sendPhoneChangedEmail } from "@/lib/notifications";

/**
 * כלי ההנהלה ללקוחות (אפיון §10), אחרי אימות זהות של הלקוח. ללקוחות בלבד: חשבון מנהל אינו נערך כאן.
 * כל פעולה נרשמת ביומן הביקורת, בלי סיסמאות, קודים או פרטי קשר.
 */
export type ToolResult<T = object> = ({ ok: true } & T) | { ok: false; error: string };
const fail = (error: string) => ({ ok: false as const, error });

const client = (id: string) =>
  prisma.user.findFirst({
    where: { id, role: "CLIENT" },
    select: { id: true, firstName: true, lastName: true, phone: true, idNumber: true, email: true, emailVerifiedAt: true, name: true, gender: true, signupPending: true },
  });

export async function updateCustomerDetails(
  adminId: string,
  userId: string,
  input: { firstName?: string; lastName?: string; phone?: string; idNumber?: string; gender?: "MALE" | "FEMALE"; verification?: string },
): Promise<ToolResult> {
  const user = await client(userId);
  if (!user) return fail("הלקוח לא נמצא");

  const data: Record<string, string> = {};
  for (const key of ["firstName", "lastName", "phone", "idNumber"] as const) {
    const raw = input[key]?.trim();
    if (!raw) continue;
    const parsed = fields[key].safeParse(raw);
    if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? "נתונים לא תקינים");
    const value = key === "phone" ? normalizePhone(parsed.data) : key === "idNumber" ? normalizeIdNumber(parsed.data) : parsed.data;
    if (value !== user[key]) data[key] = value;
  }
  if (input.gender && input.gender !== user.gender) data.gender = input.gender;
  if (!Object.keys(data).length) return fail("אין שינוי לשמור");

  const conflict = await findIdentityConflict({ phone: data.phone, idNumber: data.idNumber }, userId);
  if (conflict) return fail(conflict);
  const verification = input.verification?.trim() ?? "";
  if ((data.phone || data.idNumber) && verification.length < 3) return fail("לשינוי טלפון או מספר זהות יש לאמת את הלקוח ולרשום כיצד אומת");
  const first = data.firstName ?? user.firstName;
  const last = data.lastName ?? user.lastName;

  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      // שינוי מגדר בלבד אינו מנתק את הלקוח
      data: { ...data, ...(first && last ? { name: `${first} ${last}` } : {}), ...(Object.keys(data).some((key) => key !== "gender") ? { sessionVersion: { increment: 1 } } : {}) },
    });
    // טלפון חדש: קודי איפוס וקישורי איפוס פתוחים מתבטלים (ה-sessions כבר בוטלו בעדכון למעלה)
    if (data.phone) {
      const now = new Date();
      await tx.phoneResetCode.updateMany({ where: { userId, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: now } });
      await tx.emailVerification.updateMany({ where: { userId, purpose: "RESET", usedAt: null, invalidatedAt: null }, data: { invalidatedAt: now } });
      await tx.passwordResetToken.updateMany({ where: { userId, usedAt: null }, data: { usedAt: now } });
    }
    const reason = data.phone || data.idNumber ? `verified: ${verification.slice(0, 200)}` : undefined;
    await writeAudit(tx, { action: "CUSTOMER_DETAILS_CHANGED", adminId, userId, entityType: "User", entityId: userId, outcome: "ok", ...(reason ? { reason } : {}), after: { fields: Object.keys(data) } });
  });
  if (data.phone && user.email && user.emailVerifiedAt) {
    try {
      await sendPhoneChangedEmail(user.email, user.name);
    } catch (error) {
      console.error("[admin-tools] phone change notice failed:", error instanceof Error ? error.name : "unknown");
    }
  }
  return { ok: true };
}

/** סיסמה זמנית בספרות (כדי שאפשר להקיש בטלפון), עם חובת החלפה. מוצגת למנהל פעם אחת */
export async function setTemporaryPassword(adminId: string, userId: string): Promise<ToolResult<{ temporaryPassword: string }>> {
  if (!(await client(userId))) return fail("הלקוח לא נמצא");
  let temporaryPassword: string;
  do temporaryPassword = String(randomInt(0, 100_000_000)).padStart(8, "0");
  while (passwordPolicyError(temporaryPassword, { role: "CLIENT" }));
  const passwordHash = await hashPassword(temporaryPassword);

  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { passwordHash, mustChangePassword: true, sessionVersion: { increment: 1 } } });
    await tx.pinThrottle.deleteMany({ where: { scope: "IVR_LOGIN", subject: userId } });
    await writeAudit(tx, { action: "CUSTOMER_TEMP_PASSWORD", adminId, userId, entityType: "User", entityId: userId, outcome: "ok" });
  });
  return { ok: true, temporaryPassword };
}

/** כתובת מייל נשמרת רק אחרי אימות: שולחים קוד לכתובת, והלקוח מקריא אותו למנהל */
export async function sendEmailCode(adminId: string, userId: string, rawEmail: string): Promise<ToolResult> {
  if (!(await client(userId))) return fail("הלקוח לא נמצא");
  const email = normalizeEmail(rawEmail);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("כתובת אימייל לא תקינה");
  if (await prisma.user.findFirst({ where: { email, id: { not: userId } }, select: { id: true } })) return fail("כתובת האימייל כבר רשומה במערכת");
  const sent = await sendVerificationCode(prisma, { userId, email, channel: "phone" });
  if (sent.outcome === "cooldown") return fail("קוד נשלח לפני פחות מדקה");
  if (sent.outcome !== "sent") return fail("לא הצלחנו לשלוח את הקוד");
  await writeAudit(prisma, { action: "CUSTOMER_EMAIL_CODE_SENT", adminId, userId, entityType: "User", entityId: userId, outcome: "ok" });
  return { ok: true };
}

export async function confirmEmailCode(adminId: string, userId: string, rawEmail: string, code: string): Promise<ToolResult> {
  if (!(await client(userId))) return fail("הלקוח לא נמצא");
  const email = normalizeEmail(rawEmail);
  const pending = await prisma.emailVerification.findFirst({ where: { userId, email, purpose: "VERIFY", usedAt: null, invalidatedAt: null } });
  if (!pending || !(await verifyCode(prisma, { email, code })).ok) return fail("הקוד שגוי או שפג תוקפו");
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { sessionVersion: { increment: 1 } } });
    await writeAudit(tx, { action: "CUSTOMER_EMAIL_CHANGED", adminId, userId, entityType: "User", entityId: userId, outcome: "ok" });
  });
  return { ok: true };
}

/** הרשמה שלא הושלמה: שחרור מספר הטלפון, בלי למחוק את הרשומה */
export async function releaseSignupPhone(adminId: string, userId: string): Promise<ToolResult> {
  const user = await client(userId);
  if (!user?.signupPending) return fail("אפשר לשחרר מספר רק מהרשמה שלא הושלמה");
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: userId }, data: { phone: null } });
    await writeAudit(tx, { action: "SIGNUP_PHONE_RELEASED", adminId, userId, entityType: "User", entityId: userId, outcome: "ok" });
  });
  return { ok: true };
}
