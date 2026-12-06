import { randomUUID } from "node:crypto";
import nodemailer from "nodemailer";
import { rtlPlainText } from "@/lib/email-template";
import { isIndexableSite } from "@/lib/site";

/**
 * תשתית שליחת המיילים המרכזית. כל מייל באתר עובר כאן, ולכן ספק השליחה, ההגבלות והלוגים מוגדרים במקום אחד.
 *
 * EMAIL_PROVIDER: "smtp" (ברירת מחדל כשלא הוגדר, תואם להתנהגות הקיימת ב-Production) או "resend" (HTTPS API, פורט 443).
 *  - smtp: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM.
 *  - resend: RESEND_API_KEY, ואופציונלית EMAIL_FROM (ברירת מחדל: הקפסולה <noreply@mail.caps.co.il>).
 *
 * אבטחה: לעולם לא נרשמים בלוג מפתח API, גוף המייל, קישורים או כתובות נמענים. שגיאות מוחזרות כקוד קצר בלבד.
 * סביבה שאינה Production (Staging, פיתוח, בדיקות) שולחת רק לנמענים מאושרים: ראו assertRecipientAllowed.
 */
export const CONTACT_EMAIL = "info@caps.co.il";
export const DEFAULT_EMAIL_FROM = "הקפסולה <noreply@mail.caps.co.il>";
const RESEND_URL = "https://api.resend.com/emails";
const RESEND_TIMEOUT_MS = 10_000;

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
  /** מפתח למניעת שליחה כפולה בניסיון חוזר (Resend). מומלץ נגזר מהתוכן; בלעדיו נוצר מפתח אקראי לקריאה (ולכן מגן רק על הניסיון החוזר הפנימי) */
  idempotencyKey?: string;
};

type Env = Record<string, string | undefined>;

export function emailProvider(env: Env = process.env): "smtp" | "resend" | null {
  const value = (env.EMAIL_PROVIDER ?? "").trim().toLowerCase();
  if (value === "" || value === "smtp") return "smtp";
  if (value === "resend") return "resend";
  return null; // ערך לא מוכר = תצורה שגויה, נכשל סגור
}

/** האם הספק הנבחר מוגדר במלואו. משמש לכשל מוקדם ומפורש במקום "הצלחה" שהמייל שלה לא ייצא */
export function isEmailConfigured(env: Env = process.env): boolean {
  const provider = emailProvider(env);
  if (provider === "resend") return !!env.RESEND_API_KEY?.trim();
  if (provider === "smtp") return !!(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.SMTP_FROM);
  return false;
}

const bareAddress = (value: string) => (value.match(/<([^>]+)>/)?.[1] ?? value).trim().toLowerCase();

/**
 * מחוץ ל-Production נשלח רק לתיבת המערכת (info@caps.co.il) ולרשימה מפורשת ב-EMAIL_STAGING_ALLOWLIST (כתובות, או @דומיין,
 * מופרדות בפסיקים). ללא רשימה, Staging לא יכול לשלוח ללקוח אמיתי בכלל. Production אינו מושפע.
 */
export function assertRecipientAllowed(to: string, env: Env = process.env) {
  if (isIndexableSite(env as never)) return;
  const address = bareAddress(to);
  const allowed = (env.EMAIL_STAGING_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const ok =
    address === CONTACT_EMAIL ||
    allowed.some((rule) => (rule.startsWith("@") ? address.endsWith(rule) : address === rule));
  if (!ok) throw new Error("recipient_not_allowed");
}

const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ");

export async function sendEmail(
  msg: EmailMessage,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{ messageId?: string }> {
  if (!isEmailConfigured(env)) throw new Error("email_not_configured");
  assertRecipientAllowed(msg.to, env);
  const subject = oneLine(msg.subject);
  msg = { ...msg, text: rtlPlainText(msg.text) };
  return emailProvider(env) === "resend" ? sendViaResend({ ...msg, subject }, env, fetchImpl) : sendViaSmtp({ ...msg, subject }, env);
}

async function sendViaSmtp(msg: EmailMessage, env: Env) {
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: Number(env.SMTP_PORT) || 587,
    secure: Number(env.SMTP_PORT) === 465,
    auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    // הגבלות זמן: שליחה שרצה אחרי תשובה לגולש לא צריכה להיתקע דקות כשפורט SMTP חסום
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  const info = await transport.sendMail({
    from: env.SMTP_FROM,
    to: msg.to,
    replyTo: msg.replyTo,
    subject: msg.subject,
    text: msg.text,
    html: msg.html,
  });
  return { messageId: info.messageId as string | undefined };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendViaResend(msg: EmailMessage, env: Env, fetchImpl: typeof fetch) {
  const body = JSON.stringify({
    from: env.EMAIL_FROM?.trim() || DEFAULT_EMAIL_FROM,
    to: [msg.to],
    reply_to: msg.replyTo ?? CONTACT_EMAIL,
    subject: msg.subject,
    text: msg.text,
    ...(msg.html ? { html: msg.html } : {}),
  });
  // אותו מפתח בכל ניסיון: Resend מחזיר את התוצאה המקורית במקום לשלוח שוב
  const idempotencyKey = msg.idempotencyKey ?? randomUUID();
  let lastError = "resend_failed";
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchImpl(RESEND_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${env.RESEND_API_KEY!.trim()}`, "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
        body,
        signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
      });
      if (res.ok) {
        const data = (await res.json().catch(() => null)) as { id?: string } | null;
        return { messageId: data?.id };
      }
      // בלוג/בשגיאה: רק הסטטוס וסוג השגיאה של Resend (name), לעולם לא message (עלול לכלול כתובות) או גוף הבקשה
      const data = (await res.json().catch(() => null)) as { name?: string } | null;
      lastError = `resend_${res.status}${data?.name ? `_${String(data.name).replace(/[^\w]/g, "").slice(0, 40)}` : ""}`;
      if (res.status !== 429 && res.status < 500) break;
    } catch (error) {
      lastError = error instanceof Error && error.name === "TimeoutError" ? "resend_timeout" : "resend_network_error";
    }
    if (attempt < 2) await wait(500);
  }
  throw new Error(lastError);
}
