import { createHash } from "node:crypto";
import { CONTACT_EMAIL, isEmailConfigured, sendEmail } from "@/lib/email";
import { escapeHtml, renderEmailHtml, renderTextEmail, textToParagraphs } from "@/lib/email-template";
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
  if (!isEmailConfigured()) {
    console.warn("[notifications] ספק המייל אינו מוגדר - לא נשלח מייל אישור");
    return;
  }

  const text = `שלום ${name},\n\nהחשבון שלך במערכת קביעת הזמנות אושר על ידי מנהל המערכת.\nניתן כעת להתחבר ולקבוע הזמנות בקליניקות.\n\nאם היית מחובר/ת בעת האישור, יש להתנתק ולהתחבר מחדש כדי שהאישור ייכנס לתוקף.`;

  await sendEmail({
    to: email,
    subject: `${nonProductionSubjectTag()}החשבון שלך אושר - ניתן להזמין קליניקות`,
    text,
    html: renderTextEmail("החשבון שלך אושר", text),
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

export { CONTACT_EMAIL };

/**
 * התראה תפעולית להנהלה (למשל חריגת תשלום). נמען: PAYMENT_ALERT_EMAIL אם הוגדר, אחרת תיבת המערכת. זורקת אם SMTP
 * אינו מוגדר או שהשליחה נכשלה, כדי שהקורא יסמן "לא נשלח" וינסה שוב (שלא כמו מייל האישור, כאן אסור לבלוע כשל).
 * התוכן נבנה ע"י הקורא וחייב להיות בלי טוקנים, סודות או פרטי כרטיס.
 */
export async function sendAdminAlertEmail(alert: { subject: string; text: string }) {
  await sendEmail({ to: process.env.PAYMENT_ALERT_EMAIL?.trim() || CONTACT_EMAIL, subject: alert.subject, text: alert.text, html: renderTextEmail(alert.subject, alert.text) });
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

  return sendEmail({
    to: CONTACT_EMAIL,
    replyTo: msg.email
      ? `"${(msg.name ?? "").replace(/["\r\n]/g, "")}" <${msg.email}>`
      : undefined,
    subject: `${nonProductionSubjectTag()}פנייה חדשה מהאתר${msg.name ? ` - ${msg.name.replace(/[\r\n]/g, " ")}` : msg.phone ? ` - ${msg.phone.replace(/[\r\n]/g, " ")}` : ""}`,
    text,
    html: renderTextEmail("פנייה חדשה מהאתר", text),
  });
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

  return sendEmail({
    to: CONTACT_EMAIL,
    replyTo: req.email ? `"${req.name.replace(/["\r\n]/g, "")}" <${req.email}>` : undefined,
    subject: `${nonProductionSubjectTag()}בקשת ביטול עסקה ${req.reference} - ${oneLine(req.name)}`,
    text,
    html: renderTextEmail("בקשת ביטול עסקה", text),
  });
}

/** מייל עם תוכן אבטחה (איפוס סיסמה). זורק אם ספק המייל אינו מוגדר או אם השליחה נכשלה; הקורא רושם כשל בלי לחשוף את התוכן */
async function sendSecurityEmail(to: string, subject: string, paragraphs: string[], button?: { label: string; url: string }, idempotencyKey?: string) {
  const text = [...paragraphs, ...(button ? [`${button.label}:\n${button.url}`] : [])].join("\n\n");
  const html = renderEmailHtml({ title: subject, bodyHtml: textToParagraphs(paragraphs.join("\n\n")), button });
  await sendEmail({ to, subject: `${nonProductionSubjectTag()}${subject}`, text, html, idempotencyKey });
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
    // נגזר מהקישור (hash, בלי הטוקן עצמו): ניסיון חוזר על אותו קישור לא ישלח מייל כפול
    `pwreset-${createHash("sha256").update(link).digest("hex").slice(0, 48)}`,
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

/** התראה ששונה מספר הטלפון בחשבון. בלי המספרים עצמם */
export async function sendPhoneChangedEmail(to: string, name: string) {
  await sendSecurityEmail(to, "מספר הטלפון בחשבון שלך שונה", [
    `שלום ${name},`,
    "מספר הטלפון בחשבון שלך באתר שונה על ידי ההנהלה.",
    `אם לא ביקשת את השינוי, יש לפנות אלינו מיד בכתובת ${CONTACT_EMAIL}.`,
  ]);
}

/** נשלח לכתובת הקודמת אחרי שינוי כתובת. בלי הכתובת החדשה */
export async function sendEmailChangedEmail(to: string, name: string) {
  await sendSecurityEmail(to, "כתובת הדואר בחשבון שלך שונתה", [
    `שלום ${name},`,
    "כתובת הדואר האלקטרוני בחשבון שלך באתר שונתה, וכתובת זו אינה משמשת עוד להתחברות.",
    `אם לא ביקשת את השינוי, יש לפנות אלינו מיד בכתובת ${CONTACT_EMAIL}.`,
  ]);
}

/** קוד אימות כתובת מייל (6 ספרות, תקף 10 דקות). הקוד מופיע רק כאן ובגוף המייל: לעולם לא בלוגים */
export async function sendVerificationCodeEmail(to: string, name: string, code: string, challengeId: string, channel: "site" | "phone" | "google" = "site") {
  const subject = "קוד אימות לכתובת המייל";
  const where =
    channel === "phone" ? "יש להקיש אותו בשיחה הטלפונית" : channel === "google" ? "יש להזין אותו בפרופיל באתר כדי לקשר חשבון Google" : "יש להזין אותו במסך האימות באתר";
  const text = [
    `שלום ${name},`,
    "קוד האימות שלך באתר הקפסולה:",
    code,
    `הקוד תקף למשך 10 דקות ולשימוש חד-פעמי. ${where}.`,
    "אם לא ביקשת קוד זה, ניתן להתעלם מהמייל. אל תמסור את הקוד לאיש.",
  ].join("\n\n");
  const codeHtml = `<p dir="ltr" style="direction: ltr; text-align: center; margin: 20px 0; font-family: Arial, Helvetica, sans-serif; font-size: 32px; font-weight: bold; letter-spacing: 8px; color: #1f5f55;">${escapeHtml(code)}</p>`;
  const html = renderEmailHtml({
    title: subject,
    bodyHtml:
      textToParagraphs(`שלום ${name},\n\nקוד האימות שלך באתר הקפסולה:`) +
      codeHtml +
      textToParagraphs(`הקוד תקף למשך 10 דקות ולשימוש חד-פעמי. ${where}.\n\nאם לא ביקשת קוד זה, ניתן להתעלם מהמייל. אל תמסור את הקוד לאיש.`),
  });
  return sendEmail({ to, subject: `${nonProductionSubjectTag()}${subject}`, text, html, idempotencyKey: `evcode-${challengeId}` });
}

/**
 * מישהו ניסה להירשם עם כתובת שכבר רשומה אצלנו. נשלח לבעל הכתובת (ולא למבקש), כך שהתשובה למבקש זהה בכל מקרה
 * ואין דרך לגלות אילו כתובות רשומות. לא כולל קוד או קישור.
 */
export async function sendRegistrationAttemptNotice(to: string) {
  await sendSecurityEmail(to, "ניסיון הרשמה עם כתובת המייל שלך", [
    "שלום,",
    "התקבל ניסיון הרשמה לאתר הקפסולה עם כתובת המייל שלך, אך כבר קיים חשבון עם כתובת זו.",
    "אם זה היה אתה, ניתן להתחבר, או לבחור 'שכחתי סיסמה' במסך ההתחברות כדי לאפס את הסיסמה.",
    "אם לא ביצעת את הניסיון, אין צורך בפעולה: החשבון שלך לא שונה.",
  ]);
}
