import nodemailer from "nodemailer";
import { isIndexableSite } from "@/lib/site";

/** סימון בנושא המייל כשהוא נשלח מסביבה שאינה Production (Staging / פיתוח), כדי שבדיקות לא ייראו כפניות אמיתיות */
export function nonProductionSubjectTag(): string {
  return isIndexableSite() ? "" : "[Staging] ";
}

/**
 * הודעה שנשלחת למשתמש כשהחשבון שלו עובר לסטטוס "מאושר" (מהרשמה ראשונית, או ביטול חסימה).
 * משתמש שנרשם באתר (יש לו אימייל) מקבל מייל; משתמש שנרשם דרך ה-IVR (רק טלפון, בלי אימייל) מקבל שיחת טלפון.
 * כשל בשליחה לא אמור להפיל את פעולת האישור באדמין - קוראים לפונקציה הזו מתוך try/catch שם.
 */
export async function sendApprovalNotification(user: {
  name: string;
  email: string | null;
  phone: string | null;
}) {
  if (user.email) {
    await sendApprovalEmail(user.email, user.name);
  } else if (user.phone) {
    await sendApprovalCallViaYemot(user.phone, user.name);
  }
}

/**
 * שולח מייל אישור דרך שרת SMTP. יש להגדיר את משתני הסביבה הבאים ב-.env:
 * SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM ("כתובת השולח, לדוגמה "קליניקות <no-reply@example.com>").
 * ללא הגדרת SMTP_HOST הפונקציה רק רושמת אזהרה ל-console ולא שולחת בפועל (כדי לא לשבור פיתוח מקומי).
 */
async function sendApprovalEmail(email: string, name: string) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;

  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) {
    console.warn(
      `[notifications] SMTP אינו מוגדר (SMTP_HOST/SMTP_USER/SMTP_PASS/SMTP_FROM) - לא נשלח מייל אישור ל-${email}`,
    );
    return;
  }

  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 587,
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });

  const text = `שלום ${name},\n\nהחשבון שלך במערכת קביעת הזמנות אושר על ידי מנהל המערכת.\nניתן כעת להתחבר ולקבוע הזמנות בקליניקות.\n\nאם היית מחובר/ת בעת האישור, יש להתנתק ולהתחבר מחדש כדי שהאישור ייכנס לתוקף.`;

  await transport.sendMail({
    from: SMTP_FROM,
    to: email,
    subject: "החשבון שלך אושר - ניתן להזמין קליניקות",
    text,
    html: `<div dir="rtl" style="text-align: right; font-family: Arial, sans-serif;">${text
      .split("\n")
      .map((line) => (line ? `<p style="margin: 0 0 12px;">${line}</p>` : ""))
      .join("")}</div>`,
  });
}

/**
 * מפעיל שיחת טלפון יוצאת דרך ה-API של ימות המשיח, למשתמשים שנרשמו דרך הטלפון (אין להם אימייל).
 *
 * ⚠️ דורש השלמת הגדרות מצד המשתמש לפני שזה יעבוד בפועל:
 * 1. להקליט הודעת "אושרת/החשבון אושר" בפאנל ימות המשיח (באותו אופן שבו הוקלטו קבצי ה-IVR הקיימים,
 *    ראו src/ivr/prompts.ts), ולהגדיר אותה כשלוחת יעד לשיחה היוצאת.
 * 2. ליצור "תבנית הפצה"/קמפיין בפאנל ימות המשיח שמפנה שיחות יוצאות לאותה שלוחה, ולוודא את מזהה
 *    התבנית (templateId).
 * 3. להנפיק טוקן API (קבוע, מהגדרות פיירוול בפאנל, או זמני דרך פקודת Login) ולהגדיר אותו כ-YEMOT_API_TOKEN.
 * 4. להגדיר את מזהה התבנית כ-YEMOT_APPROVAL_TEMPLATE_ID.
 * מסמכי ה-API המלאים: https://f2.freeivr.co.il (פורום "הגדרות מתקדמות - API").
 * ללא הגדרת המשתנים האלו הפונקציה רק רושמת אזהרה ל-console ולא מבצעת שיחה בפועל.
 */
async function sendApprovalCallViaYemot(phone: string, name: string) {
  const { YEMOT_API_TOKEN, YEMOT_APPROVAL_TEMPLATE_ID } = process.env;

  if (!YEMOT_API_TOKEN || !YEMOT_APPROVAL_TEMPLATE_ID) {
    console.warn(
      `[notifications] YEMOT_API_TOKEN/YEMOT_APPROVAL_TEMPLATE_ID אינם מוגדרים - לא בוצעה שיחת אישור ל-${phone} (${name})`,
    );
    return;
  }

  const response = await fetch(
    "https://www.call2all.co.il/ym/api/RunCampaign",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token: YEMOT_API_TOKEN,
        templateId: YEMOT_APPROVAL_TEMPLATE_ID,
        phone,
      }),
    },
  );

  const data = await response.json().catch(() => null);
  if (!response.ok || data?.responseStatus !== "OK") {
    throw new Error(`Yemot RunCampaign failed: ${JSON.stringify(data)}`);
  }
}

export const CONTACT_EMAIL = "info@caps.co.il";

/**
 * התראה תפעולית להנהלה (למשל חריגת תשלום). נמען: PAYMENT_ALERT_EMAIL אם הוגדר, אחרת תיבת המערכת. זורקת אם SMTP
 * אינו מוגדר או שהשליחה נכשלה, כדי שהקורא יסמן "לא נשלח" וינסה שוב (שלא כמו מייל האישור, כאן אסור לבלוע כשל).
 * התוכן נבנה ע"י הקורא וחייב להיות בלי טוקנים, סודות או פרטי כרטיס.
 */
export async function sendAdminAlertEmail(alert: { subject: string; text: string }) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM, PAYMENT_ALERT_EMAIL } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) throw new Error("smtp_not_configured");

  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 587,
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  await transport.sendMail({
    from: SMTP_FROM,
    to: PAYMENT_ALERT_EMAIL?.trim() || CONTACT_EMAIL,
    subject: alert.subject.replace(/[\r\n]/g, " "),
    text: alert.text,
  });
}

/**
 * מעביר הודעה מטופס "צור קשר" לתיבת המייל של המערכת. Reply-To מוגדר לכתובת הפונה כדי שאפשר יהיה לחזור אליו ישירות.
 * משתמש באותה הגדרת SMTP כמו מייל האישור.
 */
export async function sendContactMessage(msg: {
  name?: string;
  email?: string;
  phone?: string;
  message?: string;
  marketingConsent?: boolean;
}) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;

  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) {
    throw new Error("SMTP is not configured");
  }

  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 587,
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });

  const text = [
    msg.name ? `שם: ${msg.name}` : null,
    msg.email ? `אימייל: ${msg.email}` : null,
    msg.phone ? `טלפון: ${msg.phone}` : null,
    `אישור דיוור: ${msg.marketingConsent ? "כן" : "לא"}`,
    "",
    msg.message ?? null,
  ]
    .filter((line) => line !== null)
    .join("\n");

  const info = await transport.sendMail({
    from: SMTP_FROM,
    to: CONTACT_EMAIL,
    replyTo: msg.email
      ? `"${(msg.name ?? "").replace(/["\r\n]/g, "")}" <${msg.email}>`
      : undefined,
    subject: `${nonProductionSubjectTag()}פנייה חדשה מהאתר${msg.name ? ` - ${msg.name.replace(/[\r\n]/g, " ")}` : msg.phone ? ` - ${msg.phone.replace(/[\r\n]/g, " ")}` : ""}`,
    text,
  });
  return { messageId: info.messageId as string | undefined };
}

/**
 * בקשת "ביטול עסקה" מהטופס הציבורי (גם ללא התחברות) לתיבת המייל של המערכת. אין כאן ביטול או החזר בפועל: ההנהלה מטפלת
 * בבקשה ידנית לפי מדיניות הביטולים. זורקת אם SMTP אינו מוגדר, כדי שהפונה יידע שהבקשה לא נמסרה.
 */
export async function sendCancellationRequest(req: {
  reference: string;
  receivedAt: Date;
  name: string;
  phone: string;
  email?: string;
  transactionType: string;
  details: string;
  reason?: string;
  account?: { userId: string; email?: string | null };
}) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) throw new Error("smtp_not_configured");

  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 587,
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
  const oneLine = (s: string) => s.replace(/[\r\n]/g, " ");
  const text = [
    `מספר פנייה: ${req.reference}`,
    `התקבלה: ${req.receivedAt.toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })} (שעון ישראל)`,
    `שם: ${req.name}`,
    `טלפון: ${req.phone}`,
    req.email ? `אימייל: ${req.email}` : null,
    req.account ? `משתמש מחובר: ${req.account.userId}${req.account.email ? ` (${req.account.email})` : ""}` : "משתמש לא מחובר",
    `סוג העסקה: ${req.transactionType}`,
    "",
    "פרטי העסקה:",
    req.details,
    req.reason ? `\nסיבה / הערות:\n${req.reason}` : null,
  ]
    .filter((line) => line !== null)
    .join("\n");

  const info = await transport.sendMail({
    from: SMTP_FROM,
    to: CONTACT_EMAIL,
    replyTo: req.email ? `"${req.name.replace(/["\r\n]/g, "")}" <${req.email}>` : undefined,
    subject: `${nonProductionSubjectTag()}בקשת ביטול עסקה ${req.reference} - ${oneLine(req.name)}`,
    text,
  });
  return { messageId: info.messageId as string | undefined };
}

const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** האם SMTP מוגדר בסביבה (כל ארבעת המשתנים). משמש לכשל מוקדם ומפורש במקום "הצלחה" שהמייל שלה לא ייצא */
export function isSmtpConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS && env.SMTP_FROM);
}

/** מייל עם תוכן אבטחה (איפוס סיסמה). זורק אם SMTP אינו מוגדר או אם השליחה נכשלה; הקורא רושם כשל בלי לחשוף את התוכן */
async function sendSecurityEmail(to: string, subject: string, paragraphs: string[], button?: { label: string; url: string }) {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, SMTP_FROM } = process.env;
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS || !SMTP_FROM) throw new Error("smtp_not_configured");

  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || 587,
    secure: Number(SMTP_PORT) === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
    // הגבלות זמן קצרות: ב-Render Free פורט SMTP יוצא עלול להיחסם ולהיתקע, ושליחה רצה אחרי התשובה ולא צריכה להיתקע דקות
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
  const text = [...paragraphs, ...(button ? [`${button.label}:\n${button.url}`] : [])].join("\n\n");
  const html = `<div dir="rtl" style="text-align: right; font-family: Arial, sans-serif;">${paragraphs
    .map((p) => `<p style="margin: 0 0 12px;">${escapeHtml(p)}</p>`)
    .join("")}${
    button
      ? `<p style="margin: 20px 0;"><a href="${escapeHtml(button.url)}" style="background: #1f5f55; color: #ffffff; padding: 12px 24px; border-radius: 8px; text-decoration: none; display: inline-block;">${escapeHtml(button.label)}</a></p><p style="margin: 0 0 12px; font-size: 13px; color: #666;">אם הכפתור אינו נפתח, ניתן להעתיק את הכתובת הבאה לדפדפן:<br><span dir="ltr">${escapeHtml(button.url)}</span></p>`
      : ""
  }</div>`;
  await transport.sendMail({ from: SMTP_FROM, to, subject: `${nonProductionSubjectTag()}${subject}`, text, html });
}

/** קישור לאיפוס סיסמה. תקף שעה אחת ולשימוש חד-פעמי */
export async function sendPasswordResetEmail(to: string, name: string, link: string) {
  await sendSecurityEmail(
    to,
    "איפוס סיסמה",
    [
      `שלום ${name},`,
      "התקבלה בקשה לאיפוס הסיסמה לחשבון שלך באתר. הקישור תקף למשך שעה אחת ולשימוש חד-פעמי.",
      "אם לא ביקשת לאפס את הסיסמה, ניתן להתעלם מהמייל: הסיסמה הנוכחית נשארת בתוקף.",
    ],
    { label: "בחירת סיסמה חדשה", url: link },
  );
}

/** התראה שהסיסמה הוחלפה (כדי שבעל החשבון ישים לב אם מישהו אחר ביצע את האיפוס) */
export async function sendPasswordChangedEmail(to: string, name: string) {
  await sendSecurityEmail(to, "הסיסמה שלך הוחלפה", [
    `שלום ${name},`,
    "הסיסמה לחשבון שלך באתר הוחלפה זה עתה.",
    `אם לא ביצעת את השינוי, יש לפנות אלינו מיד בכתובת ${CONTACT_EMAIL}.`,
  ]);
}
