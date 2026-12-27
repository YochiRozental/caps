import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { sendAdminAlertEmail } from "@/lib/notifications";
import { ALERT_RETRY_MS } from "@/lib/payments/anomalies";

/**
 * התראות תפעוליות למנהל שאינן "חריגה" במובן PaymentAnomaly (למשל: תשלום בקישור שהוחלף הופעל אוטומטית), בלי
 * מיגרציה: המצב נשמר בטבלת ה-KV הקיימת (MockProviderRecord).
 *
 *  - כל התראה מזוהה במפתח קבוע (סוג + מזהה תשלום). אחרי שליחה מוצלחת נשמר סימון "sent" ולעולם לא נשלחת שוב.
 *  - ניסיון שליחה נתפס אטומית לכל חלון של ALERT_RETRY_MS (createMany + skipDuplicates על מפתח החלון), כך שגם
 *    בקריאות מקבילות נשלח מייל אחד לכל היותר בכל חלון.
 *  - כשל בשליחה (למשל אין SMTP ב-Staging) נרשם, וההתראה נשארת "ממתינה" עד שריצת ההתאוששות התקופתית מצליחה לשלוח.
 *  - התוכן נבנה כאן בלבד: מזהי מערכת וסכומים, בלי שם, טלפון, אימייל, טוקנים או פרטי כרטיס.
 *  כשל בהתראה לעולם אינו מפיל את עיבוד התשלום.
 */

export type OpsAlertKind = "SUPERSEDED_PAID" | "SUPERSEDED_PAID_DOUBLE_TRIAL" | "LINK_UNKNOWN" | "BOOKING_REFUND_NEEDED" | "SHIFT_REFUND_NEEDED";

type Db = Pick<PrismaClient, "mockProviderRecord">;
export type SendAlert = (alert: { subject: string; text: string }) => Promise<void>;

const PREFIX = "ops-alert:";
const sentKey = (key: string) => `${PREFIX}sent:${key}`;
const pendingKey = (key: string) => `${PREFIX}pending:${key}`;
const slotKey = (key: string, now: Date) => `${PREFIX}try:${key}:${Math.floor(now.getTime() / ALERT_RETRY_MS)}`;

const TEXT: Record<OpsAlertKind, { subject: string; action: string }> = {
  SUPERSEDED_PAID: {
    subject: "התקבל תשלום בקישור תשלום שהוחלף – הכרטיסייה הופעלה אוטומטית",
    action:
      "הלקוח התחיל רכישה מחדש ושילם בקישור הקודם. התשלום אומת מול Grow והכרטיסייה הופעלה במחיר ששולם. לא בוצע החזר. " +
      "אם הלקוח שילם גם בקישור החדש - יופעלו שתי כרטיסיות (לפי ההחלטה העסקית). מומלץ לוודא מול הלקוח שזו כוונתו.",
  },
  SUPERSEDED_PAID_DOUBLE_TRIAL: {
    subject: "שני תשלומים עם הנחה חד-פעמית לאותו לקוח – שתי הכרטיסיות הופעלו",
    action:
      "הלקוח שילם בשני קישורים שכללו הנחה חד-פעמית. לפי ההחלטה העסקית שתי הכרטיסיות הופעלו במחיר ששולם; ההטבה מסומנת " +
      "כמנוצלת ואינה מקנה הנחה נוספת בעתיד. לא בוצע החזר.",
  },
  BOOKING_REFUND_NEEDED: {
    subject: "תשלום על הזמנת חדר התקבל וההזמנה לא אושרה – נדרש החזר ידני",
    action:
      "הלקוח שילם (באיחור, בקישור ישן, בתשלום כפול או אחרי שינוי יתרה) וההזמנה לא אושרה בגינו. ההחזר אינו אוטומטי: " +
      "יש לבצע אותו ב-Grow ולסמן בניהול ההחזרים (תור החזרים ממתינים) עם אסמכתה. רשומת ההחזר הממתינה כבר נוצרה.",
  },
  SHIFT_REFUND_NEEDED: {
    subject: "תשלום על רכישת משמרת התקבל והמשמרת לא הופעלה – נדרש החזר ידני",
    action:
      "הלקוח שילם (באיחור, אחרי שחרור המפגשים או אחרי ביטול הרכישה) והמשמרות כבר אינן פנויות או שהרכישה בוטלה, ולכן המשמרת לא הופעלה. " +
      "ההחזר אינו אוטומטי: יש לבצע אותו ב-Grow ולתעד. אפשר גם ליצור משמרת ידנית אם הלקוח מעוניין, ולתעד את התשלום כתשלום ידני.",
  },
  LINK_UNKNOWN: {
    subject: "רכישה פתוחה שמצב קישור התשלום שלה אינו ידוע – נדרש בירור",
    action:
      "הבקשה ליצירת קישור נשלחה ל-Make אך התשובה לא התקבלה, ולכן אי אפשר לאמת אם שולמה. הלקוח אינו יכול להתחיל רכישה " +
      "מחדש עד לבירור. יש לבדוק ב-Grow אם נוצר קישור ושולם, ולהכריע דרך תור הבירור בניהול הכספי.",
  },
};

export function buildOpsAlert(params: { kind: OpsAlertKind; paymentId: string; environment: string; amountAgorot?: number; relatedPaymentIds?: string[]; now: Date }) {
  const t = TEXT[params.kind];
  const env = params.environment === "live" ? "" : "[Sandbox/Staging] ";
  const lines = [
    t.subject,
    "",
    `סביבה: ${params.environment}`,
    `מזהה תשלום במערכת: ${params.paymentId}`,
    ...(params.amountAgorot !== undefined ? [`סכום: ${(params.amountAgorot / 100).toFixed(2)} ₪`] : []),
    ...(params.relatedPaymentIds?.length ? [`רכישות נוספות של הלקוח: ${params.relatedPaymentIds.join(", ")}`] : []),
    `זוהה: ${params.now.toISOString()}`,
    "",
    t.action,
  ];
  return { subject: `${env}${t.subject}`, text: lines.join("\n") };
}

async function claim(db: Db, key: string, data: unknown): Promise<boolean> {
  const { count } = await db.mockProviderRecord.createMany({ data: [{ key, data: data as object }], skipDuplicates: true });
  return count === 1;
}

async function attempt(db: Db, key: string, alert: { subject: string; text: string }, now: Date, send: SendAlert): Promise<boolean> {
  if (await db.mockProviderRecord.findUnique({ where: { key: sentKey(key) } })) return false;
  // ניסיון אחד לכל חלון זמן, גם בקריאות מקבילות
  if (!(await claim(db, slotKey(key, now), { at: now.getTime() }))) return false;
  try {
    await send(alert);
    await claim(db, sentKey(key), { at: Date.now() });
    await db.mockProviderRecord.deleteMany({ where: { key: pendingKey(key) } });
    return true;
  } catch (err) {
    const code = err instanceof Error && /^[a-z_]{1,40}$/.test(err.message) ? err.message : err instanceof Error ? err.name : "error";
    console.error(`[payments] ops alert failed key=${key}: ${code}`);
    await db.mockProviderRecord
      .update({ where: { key: pendingKey(key) }, data: { data: { ...alert, lastError: code, lastAttemptAt: now.getTime() } } })
      .catch(() => {});
    return false;
  }
}

/** שולח התראה פעם אחת בלבד לכל (סוג, תשלום). מחזיר true אם נשלחה עכשיו */
export async function sendOpsAlertOnce(params: {
  kind: OpsAlertKind;
  paymentId: string;
  environment: string;
  amountAgorot?: number;
  relatedPaymentIds?: string[];
  now?: Date;
  db?: Db;
  send?: SendAlert;
}): Promise<boolean> {
  const { db = defaultDb, send = sendAdminAlertEmail, now = new Date() } = params;
  const key = `${params.kind}:${params.paymentId}`;
  try {
    if (await db.mockProviderRecord.findUnique({ where: { key: sentKey(key) } })) return false;
    const alert = buildOpsAlert({ ...params, now });
    // נרשמת כ"ממתינה" לפני הניסיון: אם השליחה תיכשל, ריצת ההתאוששות תנסה שוב
    await claim(db, pendingKey(key), alert);
    return await attempt(db, key, alert, now, send);
  } catch (err) {
    console.error(`[payments] ops alert error key=${key}: ${err instanceof Error ? err.name : "error"}`);
    return false;
  }
}

/** ניסיון חוזר להתראות שטרם נשלחו (מופעל מריצת ההתאוששות). מחזיר כמה נשלחו */
export async function retryPendingOpsAlerts(params: { now?: Date; db?: Db; send?: SendAlert; limit?: number } = {}): Promise<number> {
  const { db = defaultDb, send = sendAdminAlertEmail, now = new Date(), limit = 20 } = params;
  const rows = await db.mockProviderRecord.findMany({ where: { key: { startsWith: `${PREFIX}pending:` } }, orderBy: { createdAt: "asc" }, take: limit });
  let sent = 0;
  for (const row of rows) {
    const key = row.key.slice(`${PREFIX}pending:`.length);
    const data = row.data as { subject?: string; text?: string };
    if (typeof data?.subject !== "string" || typeof data?.text !== "string") continue;
    if (await attempt(db, key, { subject: data.subject, text: data.text }, now, send)) sent++;
  }
  return sent;
}
