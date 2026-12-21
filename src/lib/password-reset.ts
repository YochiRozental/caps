import { createHash, randomBytes } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { consumeWindowedQuota } from "@/lib/db-rate-limit";
import { recordLoginSuccess } from "@/lib/login-throttle";
import { hashPassword } from "@/lib/password";
import { passwordPolicyError } from "@/lib/password-policy";
import { SITE_URL, isIndexableSite } from "@/lib/site";
import { resolveTrustedPublicOrigin, type StagingGateEnv } from "@/lib/staging-gate/config";
import { isIncompleteGoogleSignup } from "@/lib/unverified-signup";

/**
 * איפוס סיסמה ("שכחתי סיסמה"), לפי הנחיות OWASP:
 * - הטוקן הוא 256 ביט אקראיים (CSPRNG), נשלח רק במייל, ובמסד נשמר רק ה-hash שלו (SHA-256). דליפת המסד לא חושפת קישורים תקפים.
 * - חד-פעמי, ותקף שעה אחת. בקשה חדשה מבטלת את הטוקנים הפתוחים הקודמים של אותו משתמש.
 * - הבקשה אינה חושפת אם האימייל רשום (הקורא מחזיר תמיד אותה תשובה). הגבלת בקשות לפי אימייל, במסד.
 * - אחרי איפוס מוצלח: כל הטוקנים הפתוחים של המשתמש מתבטלים, ומונה ההתחברות מתאפס.
 */
export const RESET_TOKEN_TTL_MS = 60 * 60_000;

/**
 * תקרות בקשות לאיפוס, בחלון של שעה, במסד (תקפות בכל מופע של השרת):
 * - לכל אימייל: מגן על תיבת הדואר של המשתמש מהצפה.
 * - לכל כתובת IP: מגן מפני סריקה של הרבה אימיילים ממקור אחד.
 * - כללית: רשת ביטחון למקרה שה-IP מזויף (כותרות Proxy), כדי שאי אפשר יהיה להפעיל שליחת מיילים בלי גבול.
 *   נספרת רק כשמייל עומד באמת להישלח (משתמש קיים, פעיל, ובתוך תקרת האימייל). בקשות על אימיילים לא רשומים לא צורכות אותה,
 *   ולכן תוקף ללא כתובות אמיתיות לא יכול לחסום את השירות ללקוחות: כדי למצות 100 הוא צריך 34 אימיילים רשומים שונים.
 */
export const RESET_LIMITS = {
  email: { max: 3, windowMs: 60 * 60_000 },
  ip: { max: 10, windowMs: 60 * 60_000 },
  global: { max: 100, windowMs: 60 * 60_000 },
} as const;

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function generateResetToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashResetToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** בודק ורושם את תקרת ה-IP ברמת הבקשה. false = לדחות עם 429. נקרא לפני התשובה, ואינו תלוי בקיום האימייל */
export async function checkResetRequestAllowed(db: PrismaClient, ip: string, now: Date = new Date()): Promise<boolean> {
  return consumeWindowedQuota(db, { scope: "RESET_IP", subject: hash(`ip:${ip}`), ...RESET_LIMITS.ip, now });
}

const emailSubject = (email: string) => hash(`reset:${email}`);

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** בסיס כתובת הקישור: מקור מהימן בלבד, לעולם לא כותרת Host של הבקשה (מניעת Host header poisoning) */
export function resolveResetOrigin(requestUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  // Production: תמיד הכתובת הקנונית, בלי תלות במשתנה סביבה (SITE_URL שגוי לא יכול להפנות קישורי איפוס לכתובת אחרת)
  if (isIndexableSite(env as never)) return SITE_URL;
  return resolveTrustedPublicOrigin(env as StagingGateEnv, requestUrl);
}

/** הטוקן בחלק ה-fragment (#) של הכתובת: לא נשלח לשרת, לא נרשם בלוגים ולא נשלח בכותרת Referer */
export function buildResetLink(origin: string, token: string): string {
  return `${origin}/reset-password#token=${encodeURIComponent(token)}`;
}

export type ResetMail = { to: string; name: string; link: string };

/**
 * יוצר טוקן ומחזיר את פרטי המייל לשליחה, או null כשאין מה לשלוח (אימייל לא רשום, חשבון חסום, או חריגה מההגבלה).
 * הקורא שולח את המייל אחרי שהתשובה נשלחה, ומחזיר לגולש תמיד אותה תשובה בלי קשר לתוצאה.
 */
export async function createPasswordReset(
  db: PrismaClient,
  email: string,
  origin: string,
  now: Date = new Date(),
): Promise<ResetMail | null> {
  const normalized = normalizeEmail(email);
  // ההגבלה נספרת לפני בדיקת קיום המשתמש, כדי שההתנהגות זהה לאימייל רשום ושאינו רשום
  const allowed = await consumeWindowedQuota(db, { scope: "RESET_EMAIL", subject: emailSubject(normalized), ...RESET_LIMITS.email, now });
  if (!allowed) return null;

  const user = await db.user.findUnique({
    where: { email: normalized },
    select: {
      id: true, name: true, email: true, status: true, signupPending: true,
      role: true, passwordHash: true, firstName: true, lastName: true, phone: true, idNumber: true, adultDeclaredAt: true,
      oauthAccounts: { select: { id: true }, take: 1 },
    },
  });
  // הרשמה שטרם אומתה אינה מקבלת מייל איפוס: מי שאינו בעל הכתובת לא יכול להשתמש בה כדי להציף או למצות את התקרה הכללית (הבעלים נרשם מחדש)
  if (!user?.email || user.status === "BLOCKED" || user.signupPending) return null;
  // הרשמת Google שטרם הושלמה: אין לה סיסמה לאפס, והיא ממשיכה בכניסה עם Google
  if (isIncompleteGoogleSignup({ ...user, hasGoogleAccount: (user.oauthAccounts?.length ?? 0) > 0 })) return null;
  // התקרה הכללית נצרכת רק כשמייל באמת עומד להישלח (ראו RESET_LIMITS)
  if (!(await consumeWindowedQuota(db, { scope: "RESET_ALL", subject: "*", ...RESET_LIMITS.global, now }))) return null;

  const token = generateResetToken();
  await db.$transaction([
    db.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: now } }),
    db.passwordResetToken.create({
      data: { userId: user.id, tokenHash: hashResetToken(token), expiresAt: new Date(now.getTime() + RESET_TOKEN_TTL_MS) },
    }),
  ]);
  return { to: user.email, name: user.name, link: buildResetLink(origin, token) };
}

export type ConfirmResult =
  | { ok: true; email: string; name: string }
  | { ok: false; error: "invalid_token" | "policy"; message: string };

export const INVALID_TOKEN_MESSAGE = "הקישור אינו תקף או שפג תוקפו. ניתן לבקש קישור חדש.";

/** מאמת את הטוקן ומחליף סיסמה. הצריכה של הטוקן אטומית: שתי בקשות מקבילות עם אותו טוקן לא יצליחו שתיהן */
export async function confirmPasswordReset(
  db: PrismaClient,
  token: string,
  newPassword: string,
  now: Date = new Date(),
): Promise<ConfirmResult> {
  const invalid = { ok: false, error: "invalid_token", message: INVALID_TOKEN_MESSAGE } as const;
  const record = await db.passwordResetToken.findUnique({
    where: { tokenHash: hashResetToken(token) },
    include: { user: { select: { id: true, name: true, email: true, status: true, role: true, emailVerifiedAt: true } } },
  });
  if (!record || record.usedAt || record.expiresAt.getTime() <= now.getTime()) return invalid;
  const { user } = record;
  if (!user.email || user.status === "BLOCKED") return invalid;

  const policyError = passwordPolicyError(newPassword, { email: user.email, role: user.role });
  if (policyError) return { ok: false, error: "policy", message: policyError };

  const passwordHash = await hashPassword(newPassword);
  const consumed = await db.$transaction(async (tx) => {
    // תנאי usedAt=null בתוך העדכון עצמו הופך את הצריכה לאטומית
    const claim = await tx.passwordResetToken.updateMany({
      where: { id: record.id, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    });
    if (claim.count !== 1) return false;
    // הצלחה = הוכחת בעלות על התיבה: מאמתת גם את הכתובת (אם טרם אומתה) ומסירה "הרשמה ממתינה" (הסיסמה שהוגדרה בהרשמה הוחלפה כעת)
    await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, mustChangePassword: false, sessionVersion: { increment: 1 }, signupPending: false, ...(user.emailVerifiedAt ? {} : { emailVerifiedAt: now }) },
    });
    await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: now } });
    return true;
  });
  if (!consumed) return invalid;

  // המשתמש הוכיח בעלות על התיבה: מסירים חסימת התחברות שנצברה (למשל מניסיונות כושלים עם הסיסמה שנשכחה)
  await recordLoginSuccess(db, user.email);
  return { ok: true, email: user.email, name: user.name };
}

/** מחיקת טוקנים ושורות הגבלה שפג תוקפם מזה זמן (ניקיון; לא משפיע על נכונות) */
export async function purgeOldResetData(db: PrismaClient, now: Date = new Date()) {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60_000);
  await db.passwordResetToken.deleteMany({ where: { expiresAt: { lt: cutoff } } });
  await db.pinThrottle.deleteMany({ where: { scope: { startsWith: "RESET_" }, updatedAt: { lt: cutoff } } });
}

export type SendResetEmail = (to: string, name: string, link: string) => Promise<void>;

/**
 * העבודה שאחרי התשובה לגולש: יצירת טוקן ושליחת המייל. לעולם לא זורקת (אין למי), ולכן כשל SMTP לא משפיע על התשובה.
 * כשל בשליחה נרשם בלוג בלי הקישור ובלי כתובת הנמען, ומנוסה פעם נוספת (תקלת רשת רגעית). אם גם הניסיון השני נכשל,
 * המשתמש יכול לבקש קישור חדש (בתוך התקרה לאימייל). מחזיר סטטוס לצורכי בדיקות ותפעול.
 */
export async function processResetRequest(
  db: PrismaClient,
  params: { email: string; origin: string; send: SendResetEmail; retryDelayMs?: number; now?: Date },
): Promise<"sent" | "skipped" | "send_failed" | "error"> {
  const { email, origin, send, retryDelayMs = 2000, now } = params;
  let outcome: "sent" | "skipped" | "send_failed" | "error" = "skipped";
  try {
    const mail = await createPasswordReset(db, email, origin, now);
    if (mail) {
      outcome = "send_failed";
      for (let attempt = 1; attempt <= 2 && outcome !== "sent"; attempt++) {
        try {
          await send(mail.to, mail.name, mail.link);
          outcome = "sent";
        } catch (error) {
          console.error(`[password-reset] email send failed (attempt ${attempt}/2):`, error instanceof Error ? error.message : "unknown");
          if (attempt < 2 && retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        }
      }
    }
  } catch (error) {
    outcome = "error";
    console.error("[password-reset] request processing failed:", error instanceof Error ? error.name : "unknown");
  }
  try {
    await purgeOldResetData(db, now);
  } catch {
    // ניקיון בלבד
  }
  return outcome;
}
