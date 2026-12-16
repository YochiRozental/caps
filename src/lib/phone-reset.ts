import { createHmac, randomUUID, timingSafeEqual, createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { consumeWindowedQuota, releaseWindowedQuota } from "@/lib/db-rate-limit";
import { prisma } from "@/lib/prisma";
import { normalizeCallerPhone } from "@/ivr/identify";
import { phoneResetPepper, sendVerifyTzintuk, type TzintukResult } from "@/lib/yemot-tzintuk";

/**
 * איפוס סיסמה בצינתוק (ראו docs/IVR-PASSWORD-RESET-TZINTUK-SPEC.md). הקוד נקבע בידי ימות (ארבע ספרות אחרונות של המספר
 * המחייג) ונשמר אצלנו רק כ-HMAC. חד-פעמי, תקף 5 דקות, שלושה ניסיונות. קוד חדש מבטל את הקודם. אין כאן שום רישום של קוד,
 * מספר או סיסמה.
 */
export const PHONE_RESET = {
  ttlMs: 5 * 60_000,
  maxAttempts: 3,
  minGapMs: 60_000,
  coolingOffMs: 24 * 60 * 60_000,
  perUserHour: { max: 3, windowMs: 60 * 60_000 },
  perUserDay: { max: 5, windowMs: 24 * 60 * 60_000 },
  perCallerHour: { max: 5, windowMs: 60 * 60_000 },
  /** ניסיונות (כולל כאלה שימות דחתה ולא יצא בהם צינתוק): הגנה מהצפה, מעל מגבלות השליחה */
  attemptsPerUserHour: { max: 6, windowMs: 60 * 60_000 },
  attemptsPerUserDay: { max: 10, windowMs: 24 * 60 * 60_000 },
  verifyPerUserDay: { max: 10, windowMs: 24 * 60 * 60_000 },
  defaultDailyCap: 100,
} as const;

/** התקרה הכללית ליום. ערך לא תקין = ברירת המחדל */
export function dailyCap(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.PHONE_RESET_TZINTUK_DAILY_CAP);
  return Number.isInteger(n) && n >= 1 && n <= 1000 ? n : PHONE_RESET.defaultDailyCap;
}

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

function codeHmac(id: string, userId: string, code: string): string {
  return createHmac("sha256", phoneResetPepper()).update(`${id}:${userId}:${code}`).digest("hex");
}

export type PhoneResetSend = (phone: string) => Promise<TzintukResult>;

export type PhoneResetRequest =
  | { outcome: "sent" }
  | { outcome: "ineligible" }
  | { outcome: "cooldown"; retryAfterSeconds: number }
  /** retryAfterSeconds: מגבלה אישית ומתי היא נפתחת. בלעדיו: התקרה הכללית של המערכת */
  | { outcome: "limited"; retryAfterSeconds?: number }
  | { outcome: "failed" };

/**
 * שולח צינתוק למספר הרשום בחשבון בלבד (לא למספר המחייג). מדרג: זכאות, מרווח, תקרות, שליחה, ורק אחריה שמירת הקוד
 * (ביטול הקוד הקודם ושמירת החדש באותה טרנזקציה). שתי ספירות, שתיהן נתפסות לפני השליחה:
 *  - ניסיונות: כל פנייה לימות, ואינם מוחזרים לעולם (הגנה מהצפה).
 *  - שליחות: מגינות על ההוצאה ועל בעל הטלפון. מוחזרות רק כשימות השיבה שדחתה את הבקשה. תקלת רשת או תשובה בלי קוד
 *    נספרות, כי ייתכן שהצינתוק יצא.
 */
export async function requestPhoneReset(
  db: PrismaClient,
  params: { userId: string; send?: PhoneResetSend; now?: Date; env?: Record<string, string | undefined> },
): Promise<PhoneResetRequest> {
  const { userId, send = sendVerifyTzintuk, now = new Date(), env = process.env } = params;
  const user = await db.user.findUnique({ where: { id: userId }, select: { role: true, status: true, phone: true, signupPending: true } });
  const phone = normalizeCallerPhone(user?.phone);
  // מנהלים אינם מקבלים איפוס בצינתוק, וחשבון חסום אינו מקבל איפוס כלל
  if (!user || user.role !== "CLIENT" || user.status === "BLOCKED" || user.signupPending || !phone) return { outcome: "ineligible" };

  const latest = await db.phoneResetCode.findFirst({ where: { userId }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (latest && now.getTime() - latest.createdAt.getTime() < PHONE_RESET.minGapMs) {
    return { outcome: "cooldown", retryAfterSeconds: Math.ceil((PHONE_RESET.minGapMs - (now.getTime() - latest.createdAt.getTime())) / 1000) };
  }

  const day = 24 * 60 * 60_000;
  const attempts = [
    { scope: "PHRESET_TRY_USER_H", subject: userId, ...PHONE_RESET.attemptsPerUserHour },
    { scope: "PHRESET_TRY_USER_D", subject: userId, ...PHONE_RESET.attemptsPerUserDay },
    { scope: "PHRESET_TRY_ALL_D", subject: "*", max: dailyCap(env) * 2, windowMs: day },
  ];
  const sends = [
    { scope: "PHRESET_USER_H", subject: userId, ...PHONE_RESET.perUserHour },
    { scope: "PHRESET_USER_D", subject: userId, ...PHONE_RESET.perUserDay },
    { scope: "PHRESET_PHONE_H", subject: sha(`phone:${phone}`), ...PHONE_RESET.perCallerHour },
    // התקרה הכללית נצרכת אחרונה: רק כששליחה באמת עומדת לצאת
    { scope: "PHRESET_ALL_D", subject: "*", max: dailyCap(env), windowMs: day },
  ];
  const limits = [...attempts, ...sends];
  const taken: typeof limits = [];
  for (const limit of limits) {
    if (await consumeWindowedQuota(db, { ...limit, now })) {
      taken.push(limit);
      continue;
    }
    // בקשה שנדחתה לא מנצלת כלום
    for (const used of taken) await releaseWindowedQuota(db, used);
    return refusal(db, limits, now);
  }

  const sent = await send(phone);
  if (!sent.ok) {
    if (sent.notSent) for (const limit of sends) await releaseWindowedQuota(db, limit);
    console.error(`[phone-reset] tzintuk send failed reason=${sent.reason}${sent.detail ? ` ${sent.detail}` : ""}`);
    return { outcome: "failed" };
  }

  const id = randomUUID();
  await db.$transaction([
    db.phoneResetCode.updateMany({ where: { userId, usedAt: null, invalidatedAt: null }, data: { invalidatedAt: now } }),
    db.phoneResetCode.create({ data: { id, userId, codeHmac: codeHmac(id, userId, sent.code), expiresAt: new Date(now.getTime() + PHONE_RESET.ttlMs), createdAt: now } }),
  ]);
  return { outcome: "sent" };
}

/** איזו מגבלה חסמה ומתי כל המגבלות האישיות המוצו ייפתחו. בלוג: שמות המגבלות בלבד */
async function refusal(db: PrismaClient, limits: { scope: string; subject: string; max: number; windowMs: number }[], now: Date): Promise<PhoneResetRequest> {
  const full: { scope: string; subject: string; waitMs: number }[] = [];
  for (const { scope, subject, max, windowMs } of limits) {
    const row = await db.pinThrottle.findUnique({ where: { scope_subject: { scope, subject } } });
    const waitMs = row?.windowStart ? row.windowStart.getTime() + windowMs - now.getTime() : 0;
    if (waitMs > 0 && row!.failedCount >= max) full.push({ scope, subject, waitMs });
  }
  console.log(`[phone-reset] request limited scope=${full.map((l) => l.scope).join(",") || "-"}`);
  if (!full.length || full.some((l) => l.subject === "*")) return { outcome: "limited" };
  return { outcome: "limited", retryAfterSeconds: Math.ceil(Math.max(...full.map((l) => l.waitMs)) / 1000) };
}

/** יש תהליך איפוס פעיל: קוד לא מנוצל, לא מבוטל, בתוקף ועם ניסיונות שנותרו */
export async function hasPendingPhoneReset(db: PrismaClient, userId: string, now: Date = new Date()): Promise<boolean> {
  const open = await db.phoneResetCode.count({
    where: { userId, usedAt: null, invalidatedAt: null, expiresAt: { gt: now }, attempts: { lt: PHONE_RESET.maxAttempts } },
  });
  return open > 0;
}

export type PhoneResetVerify = "ok" | "wrong" | "locked" | "expired" | "none";

/**
 * מאמת קוד. כל הקשה נספרת אטומית לפני ההשוואה, וההצלחה צורכת את הקוד אטומית: שתי בדיקות מקבילות לא יצליחו שתיהן.
 * "locked" = אזלו הניסיונות (הקוד בוטל) או נחצתה תקרת הניסיונות היומית. "expired" = פג תוקף.
 */
export async function verifyPhoneReset(db: PrismaClient, params: { userId: string; code: string; now?: Date }): Promise<PhoneResetVerify> {
  const { userId, code, now = new Date() } = params;
  const row = await db.phoneResetCode.findFirst({ where: { userId, usedAt: null, invalidatedAt: null }, orderBy: { createdAt: "desc" } });
  if (!row) return "none";
  if (row.expiresAt.getTime() <= now.getTime()) return "expired";
  if (row.attempts >= PHONE_RESET.maxAttempts) return "locked";
  if (!(await consumeWindowedQuota(db, { scope: "PHRESET_VERIFY_D", subject: userId, ...PHONE_RESET.verifyPerUserDay, now }))) return "locked";

  const claimed = await db.phoneResetCode.updateMany({
    where: { id: row.id, usedAt: null, invalidatedAt: null, expiresAt: { gt: now }, attempts: { lt: PHONE_RESET.maxAttempts } },
    data: { attempts: { increment: 1 } },
  });
  if (claimed.count !== 1) return "locked";

  const expected = Buffer.from(codeHmac(row.id, userId, code), "hex");
  const stored = Buffer.from(row.codeHmac, "hex");
  if (expected.length === stored.length && timingSafeEqual(expected, stored)) {
    const used = await db.phoneResetCode.updateMany({ where: { id: row.id, usedAt: null, invalidatedAt: null }, data: { usedAt: now } });
    return used.count === 1 ? "ok" : "locked";
  }
  if (row.attempts + 1 >= PHONE_RESET.maxAttempts) {
    await db.phoneResetCode.updateMany({ where: { id: row.id, usedAt: null }, data: { invalidatedAt: now } });
    return "locked";
  }
  return "wrong";
}

// ───────────────────────────── צינון אחרי איפוס ─────────────────────────────

export const COOLING_OFF_MESSAGE = "בעקבות איפוס הסיסמה בטלפון, שינוי פרטי זיהוי והחזרים כספיים אינם זמינים למשך 24 שעות. לפנייה לשירות לקוחות.";

export function isCoolingOff(user: { coolingOffUntil?: Date | null }, now: Date = new Date()): boolean {
  return !!user.coolingOffUntil && user.coolingOffUntil.getTime() > now.getTime();
}

export const coolingOffEnd = (now: Date = new Date()) => new Date(now.getTime() + PHONE_RESET.coolingOffMs);

/** ניקוי שורות ישנות (קודים שפג תוקפם מזה זמן). לא משפיע על נכונות */
export async function purgeOldPhoneResetCodes(db: PrismaClient, now: Date = new Date()) {
  await db.phoneResetCode.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 24 * 60 * 60_000) } } });
}

/** האם המשתמש בצינון כרגע (קריאה למסד). לשימוש במסלולי החזר כספי */
export async function isCoolingOffUser(userId: string, now: Date = new Date(), db: PrismaClient = prisma): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { coolingOffUntil: true } });
  return !!user && isCoolingOff(user, now);
}
