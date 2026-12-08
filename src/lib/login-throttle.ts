import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { consumeWindowedQuota, isWindowedQuotaExhausted, resetWindowedQuota } from "@/lib/db-rate-limit";

/**
 * הגבלת ניסיונות התחברות בסיסמה (brute force / credential stuffing), עמידה במסד (PinThrottle): שורדת restart ופועלת בכל מופע.
 * נספרים כשלונות בלבד, בשלוש רמות, כדי שלא יהיה אפשר לנעול משתמש לגיטימי מרחוק:
 *  - PAIR  (אימייל + IP): 8 כשלונות ב-15 דקות. תוקף מ-IP אחד נועל רק את עצמו מול אותו חשבון, ולא את בעל החשבון (שמתחבר מ-IP אחר).
 *  - EMAIL (אימייל בלבד): 40 כשלונות בשעה. תקרה מבוזרת מול ניחוש מרובה-IP; גבוהה מספיק כדי שנעילה מרחוק תעלה הרבה ניסיונות.
 *  - IP    (כל האימיילים): 40 כשלונות ב-15 דקות. מגביל credential stuffing מכתובת אחת.
 * הנושאים נשמרים כ-hash בלבד. הצלחה מאפסת את PAIR ו-EMAIL. איפוס סיסמה (הוכחת בעלות על התיבה) מאפס גם הוא.
 * התשובה למשתמש זהה בכל המקרים (גם לאימייל לא רשום), כדי לא לחשוף אילו חשבונות קיימים.
 */
export const LOGIN_THROTTLE_POLICY = { maxAttempts: 8, blockMinutes: 15 };
export const LOGIN_LIMITS = {
  pair: { max: LOGIN_THROTTLE_POLICY.maxAttempts, windowMs: LOGIN_THROTTLE_POLICY.blockMinutes * 60_000 },
  email: { max: 40, windowMs: 60 * 60_000 },
  ip: { max: 40, windowMs: 15 * 60_000 },
} as const;

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const norm = (email: string) => email.trim().toLowerCase();

export const loginSubject = (email: string) => sha(`login:${norm(email)}`);
/** קידומת = hash האימייל, כדי שאיפוס סיסמה יוכל לאפס את כל זוגות (אימייל, IP) של אותו חשבון */
const pairPrefix = (email: string) => `${sha(`login-pair:${norm(email)}`)}.`;
const pairSubject = (email: string, ip: string) => `${pairPrefix(email)}${sha(ip)}`;
const ipSubject = (ip: string) => sha(`login-ip:${ip}`);

/** true = מותר לנסות עכשיו (אף תקרה לא מוצתה). קריאה בלבד: אינה צורכת */
export async function isLoginAllowed(db: PrismaClient, email: string, ip: string, now: Date = new Date()): Promise<boolean> {
  const checks = [
    { scope: "LOGIN_PAIR", subject: pairSubject(email, ip), ...LOGIN_LIMITS.pair },
    { scope: "LOGIN_EMAIL", subject: loginSubject(email), ...LOGIN_LIMITS.email },
    { scope: "LOGIN_IP", subject: ipSubject(ip), ...LOGIN_LIMITS.ip },
  ];
  for (const c of checks) if (await isWindowedQuotaExhausted(db, { ...c, now })) return false;
  return true;
}

/** רושם כשלון התחברות בשלוש הרמות */
export async function recordLoginFailure(db: PrismaClient, email: string, ip: string, now: Date = new Date()) {
  await consumeWindowedQuota(db, { scope: "LOGIN_PAIR", subject: pairSubject(email, ip), ...LOGIN_LIMITS.pair, now });
  await consumeWindowedQuota(db, { scope: "LOGIN_EMAIL", subject: loginSubject(email), ...LOGIN_LIMITS.email, now });
  await consumeWindowedQuota(db, { scope: "LOGIN_IP", subject: ipSubject(ip), ...LOGIN_LIMITS.ip, now });
}

/** התחברות מוצלחת / איפוס סיסמה (הוכחת בעלות על התיבה): מאפס את מוני החשבון (לא את מונה ה-IP הכללי). ip: אם ידוע, מאפס רק את הזוג שלו; אחרת את כל זוגות החשבון */
export async function recordLoginSuccess(db: PrismaClient, email: string, ip?: string) {
  await resetWindowedQuota(db, "LOGIN_EMAIL", loginSubject(email));
  if (ip) await resetWindowedQuota(db, "LOGIN_PAIR", pairSubject(email, ip));
  else await db.pinThrottle.deleteMany({ where: { scope: "LOGIN_PAIR", subject: { startsWith: pairPrefix(email) } } });
}
