import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { sendEmail, type EmailMessage } from "@/lib/email";
import { renderEmailHtml, textToParagraphs } from "@/lib/email-template";
import { SITE_URL, isIndexableSite } from "@/lib/site";
import { resolveTrustedPublicOrigin, type StagingGateEnv } from "@/lib/staging-gate/config";
import { isUnverifiedNewUser } from "@/lib/unverified-signup";

/**
 * התראת מייל למנהל על משתמש חדש שממתין לאישור. נשלחת פעם אחת בלבד לכל משתמש:
 *  - הרשמה רגילה: מיד אחרי יצירת המשתמש.
 *  - הרשמה דרך Google: רק אחרי השלמת הפרטים ואישור התקנון (המשתמש מוכן לאישור), לא ביצירת החשבון.
 *
 * בלי מיגרציה: המצב נשמר בטבלת ה-KV הקיימת (MockProviderRecord), באותו דפוס של התראות התשלום (ops-alerts.ts), אבל עם
 * נמען ומנגנון ניסיון חוזר נפרדים:
 *  - אחרי שליחה מוצלחת נשמר סימון "sent" ולעולם לא נשלח שוב (התחברות חוזרת, השלמת פרטים חוזרת).
 *  - ניסיון שליחה נתפס אטומית לכל חלון זמן (createMany + skipDuplicates), כך שבקשות מקבילות שולחות לכל היותר מייל אחד.
 *  - כשל שליחה נרשם (קוד קצר בלבד), ההתראה נשארת "ממתינה" וריצת ההתאוששות התקופתית (cron) מנסה שוב.
 * כשל בהתראה לעולם אינו מכשיל הרשמה. התוכן: שם, אימייל וטלפון בלבד. בלי ת"ז, סיסמה או כל מידע רגיש אחר.
 */

export const NEW_USER_ALERT_DEFAULT_EMAIL = "newusers@caps.co.il";
export const NEW_USER_ALERT_SUBJECT = "הקפסולה | משתמש חדש ממתין לאישור";
const RETRY_WINDOW_MS = 10 * 60_000;
/** כמה זמן הקורא ממתין לשליחה לפני שהוא ממשיך (השליחה עצמה ממשיכה ברקע, ואם תיכשל תנוסה שוב ב-cron) */
const CALLER_WAIT_MS = 4_000;
const PREFIX = "new-user-alert:";
const sentKey = (userId: string) => `${PREFIX}sent:${userId}`;
const pendingKey = (userId: string) => `${PREFIX}pending:${userId}`;
const slotKey = (userId: string, now: Date) => `${PREFIX}try:${userId}:${Math.floor(now.getTime() / RETRY_WINDOW_MS)}`;

type Env = Record<string, string | undefined>;
type Db = Pick<PrismaClient, "mockProviderRecord" | "user">;
export type SendNewUserEmail = (msg: EmailMessage) => Promise<unknown>;

const bareAddress = (value: string) => (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();

/**
 * נמען ההתראה, ללא תלות ב-PAYMENT_ALERT_EMAIL.
 * Production: NEW_USER_ALERT_EMAIL, ובלעדיו newusers@caps.co.il.
 * מחוץ ל-Production (Staging, פיתוח): רק כתובת שהוגדרה במפורש ב-NEW_USER_ALERT_EMAIL וגם נכללת ב-EMAIL_STAGING_ALLOWLIST
 * (כתובת העסק האמיתית). ללא כתובת כזו לא נשלח כלום. כך Staging אינו יכול לשלוח לתיבת העסק גם בהגדרה שגויה.
 */
export function resolveNewUserAlertRecipient(env: Env = process.env): string | null {
  return explainNewUserAlertRecipient(env).recipient;
}

/** כמו resolveNewUserAlertRecipient, ועם סיבת הדחייה (לא חושף את ערך המשתנה): unset = ריק/לא מוגדר, not_in_allowlist = הכתובת אינה ב-EMAIL_STAGING_ALLOWLIST (מחוץ ל-Production) */
export function explainNewUserAlertRecipient(env: Env = process.env): { recipient: string | null; reason?: "unset" | "not_in_allowlist" } {
  const configured = env.NEW_USER_ALERT_EMAIL?.trim();
  if (isIndexableSite(env as never)) return { recipient: configured || NEW_USER_ALERT_DEFAULT_EMAIL };
  if (!configured) return { recipient: null, reason: "unset" };
  // אותו כלל כמו assertRecipientAllowed ב-email.ts (כתובת מדויקת או @דומיין), אבל בלי היתר אוטומטי לתיבת info@: חייבת רשימה מפורשת
  const address = bareAddress(configured);
  const allowed = (env.EMAIL_STAGING_ALLOWLIST ?? "")
    .split(",")
    .map((r) => r.trim().toLowerCase())
    .filter(Boolean);
  const ok = allowed.some((rule) => (rule.startsWith("@") ? address.endsWith(rule) : address === rule));
  return ok ? { recipient: configured } : { recipient: null, reason: "not_in_allowlist" };
}

/** מקור הכתובת לכפתור. Production: תמיד הכתובת הקנונית. אחרת: מקור מהימן של הסביבה, לעולם לא כותרת Host */
export function resolveAlertOrigin(requestUrl: string, env: Env = process.env): string {
  if (isIndexableSite(env as never)) return SITE_URL;
  return resolveTrustedPublicOrigin(env as StagingGateEnv, requestUrl);
}

const clean = (s: string | null | undefined) => (s ?? "").replace(/[\u0000-\u001f\u007f‎‏‪-‮]+/g, " ").trim();

export function formatIsraelDateTime(date: Date): string {
  return new Intl.DateTimeFormat("he-IL", {
    timeZone: "Asia/Jerusalem",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export function buildNewUserAlert(params: {
  user: { name: string; email: string | null; phone: string | null; createdAt: Date };
  origin: string;
  subjectTag?: string;
}): Pick<EmailMessage, "subject" | "text" | "html"> {
  const { user, origin, subjectTag = "" } = params;
  const url = `${origin}/admin/users`;
  const button = { label: "מעבר לניהול משתמשים", url };
  const text = [
    "משתמש חדש נרשם לאתר וממתין לאישור מנהל.",
    "",
    `שם מלא: ${clean(user.name) || "לא צוין"}`,
    `כתובת מייל: ${clean(user.email) || "לא צוינה"}`,
    `מספר טלפון: ${clean(user.phone) || "לא צוין"}`,
    `תאריך ושעת הרשמה: ${formatIsraelDateTime(user.createdAt)} (שעון ישראל)`,
    "",
    "המשתמש ממתין לאישור מנהל ולא יוכל להזמין קליניקות עד לאישור.",
  ].join("\n");
  const subject = `${subjectTag}${NEW_USER_ALERT_SUBJECT}`;
  return {
    subject,
    text: `${text}\n\n${button.label}:\n${url}`,
    html: renderEmailHtml({ title: NEW_USER_ALERT_SUBJECT, bodyHtml: textToParagraphs(text), button }),
  };
}

async function claim(db: Db, key: string, data: object): Promise<boolean> {
  const { count } = await db.mockProviderRecord.createMany({ data: [{ key, data }], skipDuplicates: true });
  return count === 1;
}

/** שורת לוג תפעולית: מזהה משתמש בלבד, לעולם לא שם, כתובת או תוכן (לכתובת הנמען נרשם הדומיין בלבד) */
const log = (userId: string, message: string) => console.log(`[new-user-alert] userId=${userId} ${message}`);

const errorCode = (err: unknown) => (err instanceof Error && /^[a-z0-9_]{1,60}$/.test(err.message) ? err.message : err instanceof Error ? err.name : "error");

type Deps = { db: Db; send: SendNewUserEmail; env: Env; now: Date };

/** ניסיון שליחה אחד (תפוס לחלון זמן). מחזיר true אם נשלח עכשיו */
async function attempt(userId: string, origin: string, recipient: string, deps: Deps): Promise<boolean> {
  const { db, send, env, now } = deps;
  if (await db.mockProviderRecord.findUnique({ where: { key: sentKey(userId) } })) {
    log(userId, "skip reason=already_sent");
    return false;
  }
  if (!(await claim(db, slotKey(userId, now), { at: now.getTime() }))) {
    log(userId, "skip reason=attempt_already_claimed_in_window");
    return false;
  }
  try {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { name: true, firstName: true, lastName: true, email: true, phone: true, idNumber: true, adultDeclaredAt: true, createdAt: true, status: true, role: true, emailVerifiedAt: true, signupPending: true, passwordHash: true, _count: { select: { oauthAccounts: true } } },
    });
    // המשתמש נמחק, אושר, נחסם או שאינו לקוח: אין מה להתריע עליו, וההתראה נסגרת
    if (!user || user.status !== "PENDING" || user.role !== "CLIENT") {
      await claim(db, sentKey(userId), { at: now.getTime(), skipped: true });
      await db.mockProviderRecord.deleteMany({ where: { key: pendingKey(userId) } });
      log(userId, "skip reason=not_pending_client");
      return false;
    }
    // רשת ביטחון: אין התראה על הרשמה שטרם הושלמה (גם אם נקראנו מנתיב שגוי או מניסיון חוזר ישן). נשארת ממתינה עד ההשלמה
    if (isUnverifiedNewUser({ ...user, hasGoogleAccount: (user._count?.oauthAccounts ?? 0) > 0 })) {
      log(userId, "skip reason=signup_incomplete");
      return false;
    }
    const mail = buildNewUserAlert({ user, origin, subjectTag: isIndexableSite(env as never) ? "" : "[Staging] " });
    const result = (await send({ to: recipient, ...mail, idempotencyKey: `new-user-alert-${userId}` })) as { messageId?: string } | undefined;
    await claim(db, sentKey(userId), { at: now.getTime() });
    await db.mockProviderRecord.deleteMany({ where: { key: pendingKey(userId) } });
    const messageId = String(result?.messageId ?? "none").replace(/[^\w.@<>-]/g, "");
    const toDomain = (recipient.split("@").pop() ?? "").replace(/[^\w.-]/g, "");
    log(userId, `sent messageId=${messageId} toDomain=${toDomain}`);
    return true;
  } catch (err) {
    // רק קוד קצר: לעולם לא כתובת, שם או תוכן
    console.error(`[new-user-alert] send failed userId=${userId}: ${errorCode(err)}`);
    await db.mockProviderRecord
      .update({ where: { key: pendingKey(userId) }, data: { data: { origin, lastError: errorCode(err), lastAttemptAt: now.getTime() } } })
      .catch(() => {});
    return false;
  }
}

const soft = <T>(p: Promise<T>, ms: number): Promise<T | undefined> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    p.then(
      (v) => (clearTimeout(timer), resolve(v)),
      () => (clearTimeout(timer), resolve(undefined)),
    );
  });

/**
 * מתריע על משתמש חדש הממתין לאישור, פעם אחת בלבד. לעולם אינו זורק: כשל נרשם בלוג ונשאר לניסיון חוזר.
 * מחזיר true אם המייל נשלח עכשיו.
 */
export async function notifyNewUserPending(params: {
  userId: string;
  requestUrl: string;
  now?: Date;
  db?: Db;
  send?: SendNewUserEmail;
  env?: Env;
}): Promise<boolean> {
  const { userId, requestUrl, now = new Date(), db = defaultDb, send = sendEmail, env = process.env } = params;
  try {
    log(userId, "notify called");
    const { recipient, reason } = explainNewUserAlertRecipient(env);
    if (!recipient) {
      console.warn(`[new-user-alert] no allowed recipient in this environment (reason=${reason}: NEW_USER_ALERT_EMAIL is ${reason === "unset" ? "empty or not set" : "not listed in EMAIL_STAGING_ALLOWLIST, which is required outside Production"}) - no alert sent`);
      return false;
    }
    if (await db.mockProviderRecord.findUnique({ where: { key: sentKey(userId) } })) return false;
    const origin = resolveAlertOrigin(requestUrl, env);
    // נרשמת כ"ממתינה" לפני הניסיון: אם השליחה תיכשל או התהליך ייפסק, ריצת ה-cron תנסה שוב
    await claim(db, pendingKey(userId), { origin });
    const sent = await soft(attempt(userId, origin, recipient, { db, send, env, now }), CALLER_WAIT_MS);
    if (sent === undefined) log(userId, "still sending after caller wait; continues in background");
    return sent === true;
  } catch (err) {
    console.error(`[new-user-alert] error userId=${userId}: ${errorCode(err)}`);
    return false;
  }
}

/** ניסיון חוזר להתראות שטרם נשלחו (מופעל מריצת ההתאוששות התקופתית). מחזיר כמה נשלחו */
export async function retryPendingNewUserAlerts(params: { now?: Date; db?: Db; send?: SendNewUserEmail; env?: Env; limit?: number } = {}): Promise<number> {
  const { now = new Date(), db = defaultDb, send = sendEmail, env = process.env, limit = 20 } = params;
  try {
    const recipient = resolveNewUserAlertRecipient(env);
    if (!recipient) return 0;
    const rows = await db.mockProviderRecord.findMany({ where: { key: { startsWith: `${PREFIX}pending:` } }, orderBy: { createdAt: "asc" }, take: limit });
    let sent = 0;
    for (const row of rows) {
      const userId = row.key.slice(`${PREFIX}pending:`.length);
      const origin = (row.data as { origin?: unknown } | null)?.origin;
      if (typeof origin !== "string") continue;
      if (await attempt(userId, origin, recipient, { db, send, env, now })) sent++;
    }
    return sent;
  } catch (err) {
    console.error(`[new-user-alert] retry error: ${errorCode(err)}`);
    return 0;
  }
}
