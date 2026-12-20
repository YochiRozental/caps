import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { consumeWindowedQuota } from "@/lib/db-rate-limit";

/**
 * אימות בעלות על כתובת מייל בקוד בן 6 ספרות.
 *
 * - הקוד נוצר ב-CSPRNG (randomInt), תקף 10 דקות, ומותר לכל קוד עד 5 ניסיונות. שליחה חוזרת רק אחרי 60 שניות.
 * - במסד נשמר HMAC-SHA256 עם מפתח שנגזר מסוד השרת (AUTH_SECRET), מקושר ל-id של האתגר ולכתובת. קוד בעל 1,000,000 אפשרויות
 *   אינו מוגן ע"י SHA-256 פשוט (ניתן לפיצוח אופליין בשניות), ולכן נדרש הסוד. לעולם לא נשמר הקוד עצמו.
 * - קוד חדש מבטל את הקודמים, אבל מונה הניסיונות לא מתאפס "בחינם": קיימת בנוסף תקרת ניסיונות לכל כתובת בחלון של שעה (במסד), כך שאי אפשר
 *   להמשיך לנחש ע"י בקשת קוד חדש שוב ושוב.
 * - האימות אטומי וחד-פעמי: ניסיון נספר לפני ההשוואה (UPDATE מותנה), וצריכת הקוד היא UPDATE מותנה ב-usedAt=null.
 * - אימות המייל אינו אישור מנהל: שני מנגנונים עצמאיים. כאן לא נוגעים ב-status.
 */
export const CODE_LENGTH = 6;
export const CODE_TTL_MS = 10 * 60_000;
export const MAX_CODE_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 60_000;

/** תקרות שליחה וניסיון (במסד, שורדות restart ופועלות בכל מופע). חלון של שעה */
export const VERIFY_LIMITS = {
  sendPerEmail: { max: 5, windowMs: 60 * 60_000 },
  sendPerIp: { max: 20, windowMs: 60 * 60_000 },
  sendGlobal: { max: 400, windowMs: 60 * 60_000 },
  attemptPerEmail: { max: 15, windowMs: 60 * 60_000 },
  attemptPerIp: { max: 60, windowMs: 60 * 60_000 },
} as const;

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

function hmacKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const secret = env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET missing");
  return createHmac("sha256", secret).update("email-verification:v1").digest();
}

export function generateCode(): string {
  return String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
}

export function hashCode(challengeId: string, email: string, code: string): string {
  return createHmac("sha256", hmacKey()).update(`${challengeId}:${normalizeEmail(email)}:${code}`).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/** נושאי ההגבלה נשמרים כ-hash בלבד (בלי כתובת המייל או ה-IP) */
export const verifyEmailSubject = (email: string) => sha(`verify-email:${normalizeEmail(email)}`);
export const verifyIpSubject = (ip: string) => sha(`verify-ip:${ip}`);

export type IssueResult =
  | { status: "sent"; challengeId: string; code: string; userId: string; name: string; to: string }
  | { status: "cooldown"; retryAfterSeconds: number }
  | { status: "limited" }
  | { status: "skipped" };

/** CHANGE_EMAIL: שינוי כתובת בקו או בניהול. מאמת כמו VERIFY, אבל אינו מתקבל במסך האימות באתר */
export type CodePurpose = "VERIFY" | "RESET" | "GOOGLE_LINK" | "CHANGE_EMAIL";

/** האם לכתובת הזו מותר עוד קוד: משתמש קיים, ממתין לאימות. null = אין משתמש כזה (הקורא מחזיר תשובה אחידה) */
async function loadTarget(db: PrismaClient, userId: string) {
  return db.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, role: true, emailVerifiedAt: true } });
}

/**
 * יוצר אתגר חדש (ומבטל קודמים) ומחזיר את הקוד לשליחה. אינו שולח: הקורא שולח, ואם השליחה נכשלה קורא ל-discardChallenge.
 * `email` = הכתובת שיש לאמת (כתובת המשתמש; בשינוי כתובת - הכתובת החדשה).
 */
export async function issueCode(
  db: PrismaClient,
  params: { userId: string; email: string; ip?: string; now?: Date; purpose?: CodePurpose },
): Promise<IssueResult> {
  const { userId, now = new Date(), purpose = "VERIFY" } = params;
  const email = normalizeEmail(params.email);
  const user = await loadTarget(db, userId);
  if (!user) return { status: "skipped" };

  // המתנה בין שליחות: לפי האתגר האחרון שנשלח בפועל (אתגר שהשליחה שלו נכשלה נמחק, ולכן אינו חוסם ניסיון חוזר)
  const last = await db.emailVerification.findFirst({ where: { userId, email, purpose }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (last) {
    const wait = RESEND_COOLDOWN_MS - (now.getTime() - last.createdAt.getTime());
    if (wait > 0) return { status: "cooldown", retryAfterSeconds: Math.ceil(wait / 1000) };
  }

  const limits = VERIFY_LIMITS;
  if (!(await consumeWindowedQuota(db, { scope: "VERIFY_SEND_EMAIL", subject: verifyEmailSubject(email), ...limits.sendPerEmail, now }))) return { status: "limited" };
  if (params.ip && !(await consumeWindowedQuota(db, { scope: "VERIFY_SEND_IP", subject: verifyIpSubject(params.ip), ...limits.sendPerIp, now }))) return { status: "limited" };
  if (!(await consumeWindowedQuota(db, { scope: "VERIFY_SEND_ALL", subject: "*", ...limits.sendGlobal, now }))) return { status: "limited" };

  const id = randomUUID();
  const code = generateCode();
  await db.$transaction([
    db.emailVerification.updateMany({ where: { userId, purpose, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: now } }),
    db.emailVerification.create({
      data: { id, userId, email, purpose, codeHash: hashCode(id, email, code), expiresAt: new Date(now.getTime() + CODE_TTL_MS), createdAt: now },
    }),
  ]);
  return { status: "sent", challengeId: id, code, userId, name: user.name, to: email };
}

/** שליחת המייל נכשלה: מוחקים את האתגר החדש (כך שאינו חוסם ניסיון חוזר ואינו משאיר קוד שלא נשלח) */
export async function discardChallenge(db: PrismaClient, challengeId: string) {
  await db.emailVerification.deleteMany({ where: { id: challengeId, usedAt: null } });
}

export type VerifyResult =
  | { ok: true; userId: string; wasSignupPending: boolean }
  /** סיבה אחת בלבד כלפי חוץ: הקורא מחזיר הודעה אחידה, בלי לחשוף אם הכתובת רשומה */
  | { ok: false };

/**
 * בודק קוד. כל ניסיון נספר באופן אטומי לפני ההשוואה, כך שבקשות מקבילות אינן עוקפות את תקרת 5 הניסיונות.
 * התאמה: צריכת האתגר אטומית (UPDATE מותנה), ובאותה טרנזקציה מסומן המשתמש כמאומת. שתי בקשות מקבילות עם הקוד הנכון - רק אחת מצליחה.
 */
export async function verifyCode(
  db: PrismaClient,
  /** userId: הקוד חייב להיות של החשבון הזה (שני חשבונות יכולים לבקש קוד לאותה כתובת) */
  params: { email: string; code: string; now?: Date; purpose?: CodePurpose; userId?: string },
): Promise<VerifyResult> {
  const { now = new Date(), purpose = "VERIFY" } = params;
  const email = normalizeEmail(params.email);
  if (!/^\d{6}$/.test(params.code)) return { ok: false };

  const challenge = await db.emailVerification.findFirst({
    where: { email, purpose, usedAt: null, invalidatedAt: null, expiresAt: { gt: now }, ...(params.userId && { userId: params.userId }) },
    orderBy: { createdAt: "desc" },
  });
  if (!challenge) return { ok: false };

  const counted = await db.emailVerification.updateMany({
    where: { id: challenge.id, usedAt: null, invalidatedAt: null, expiresAt: { gt: now }, attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) return { ok: false };

  if (!safeEqualHex(hashCode(challenge.id, email, params.code), challenge.codeHash)) return { ok: false };

  try {
    return await db.$transaction(async (tx) => {
      const claim = await tx.emailVerification.updateMany({
        where: { id: challenge.id, usedAt: null, invalidatedAt: null, expiresAt: { gt: now } },
        data: { usedAt: now },
      });
      if (claim.count !== 1) return { ok: false as const };
      const user = await tx.user.findUnique({ where: { id: challenge.userId }, select: { id: true, email: true, signupPending: true } });
      if (!user) return { ok: false as const };
      // איפוס סיסמה: הקוד רק מוכיח בעלות. הסיסמה נשמרת אחרי שהלקוח בוחר אותה
      // רק VERIFY ו-CHANGE_EMAIL משנים את החשבון
      if (purpose !== "VERIFY" && purpose !== "CHANGE_EMAIL") return { ok: true as const, userId: user.id, wasSignupPending: user.signupPending };
      await tx.user.update({
        where: { id: user.id },
        // בשינוי כתובת (challenge.email שונה מהנוכחית) הכתובת מוחלפת רק עכשיו, אחרי ההוכחה. unique על email מונע התנגשות
        data: { email: challenge.email, emailVerifiedAt: now, signupPending: false },
      });
      await tx.emailVerification.updateMany({ where: { userId: user.id, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: now } });
      // הכתובת הוחלפה: קישורי איפוס שנשלחו לכתובת הקודמת לא יאפסו את החשבון
      if (user.email && user.email !== challenge.email) await tx.passwordResetToken.updateMany({ where: { userId: user.id, usedAt: null }, data: { usedAt: now } });
      return { ok: true as const, userId: user.id, wasSignupPending: user.signupPending };
    });
  } catch {
    // התנגשות ייחודיות (הכתובת נתפסה בינתיים) או תקלה: האימות לא הושלם
    return { ok: false };
  }
}

/** ניקוי אתגרים ותקרות שפג תוקפם מזה זמן (לא משפיע על נכונות) */
export async function purgeOldVerifications(db: PrismaClient, now: Date = new Date()) {
  const cutoff = new Date(now.getTime() - 24 * 60 * 60_000);
  await db.emailVerification.deleteMany({ where: { createdAt: { lt: cutoff } } });
  await db.pinThrottle.deleteMany({ where: { scope: { startsWith: "VERIFY_" }, updatedAt: { lt: cutoff } } });
}

/** תקרת ניסיונות אימות (מניעת ניחוש ע"י בקשת קוד חדש שוב ושוב): לפי כתובת ולפי IP. true = מותר */
export async function allowVerifyAttempt(db: PrismaClient, email: string, ip: string | undefined, now: Date = new Date()): Promise<boolean> {
  const limits = VERIFY_LIMITS;
  if (!(await consumeWindowedQuota(db, { scope: "VERIFY_TRY_EMAIL", subject: verifyEmailSubject(email), ...limits.attemptPerEmail, now }))) return false;
  if (ip && !(await consumeWindowedQuota(db, { scope: "VERIFY_TRY_IP", subject: verifyIpSubject(ip), ...limits.attemptPerIp, now }))) return false;
  return true;
}
