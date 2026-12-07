/**
 * תבנית HTML משותפת לכל המיילים בעברית. הכול inline ומבוסס טבלאות, לתאימות עם Gmail ו-Outlook:
 * lang="he", dir="rtl", יישור לימין, וכתובות מייל / טלפונים / קישורים נעטפים ב-LTR כדי שלא יתהפכו בתוך משפט עברי.
 * התוכן עצמו (הטקסט) אינו משתנה: אותו טקסט נשלח גם כ-plain text (החלופה), וה-HTML הוא רק תצוגה שלו.
 */

export const escapeHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const FONT = "Arial, Helvetica, sans-serif";
const LTR_STYLE = "direction: ltr; unicode-bidi: embed; white-space: nowrap;";
const URL_LTR_STYLE = "direction: ltr; unicode-bidi: embed; word-break: break-all;";

// סדר חשוב: קישור, מייל, ואז טלפון (כולל קידומת בינלאומית, מקפים או רווחים)
const LTR_TOKEN = /(https?:\/\/[^\s<>"]+)|([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})|((?<![\w.])\+?\d{2,4}(?:[-\s]\d{2,4}){1,3}(?![\w])|(?<![\w.])\+?\d{7,15}(?![\w]))/g;

/** מחרוזת בטוחה ל-HTML, שבה קישורים, כתובות מייל ומספרי טלפון עטופים ב-LTR */
export function ltrIsolate(raw: string): string {
  let out = "";
  let last = 0;
  for (const m of raw.matchAll(LTR_TOKEN)) {
    const index = m.index ?? 0;
    out += escapeHtml(raw.slice(last, index));
    // סימני פיסוק בסוף קישור (נקודה, פסיק, סוגר) שייכים למשפט ולא לכתובת
    const token = m[0];
    const trimmed = m[1] ? token.replace(/[.,;:!?)\]]+$/, "") : token;
    const style = m[1] ? URL_LTR_STYLE : LTR_STYLE;
    out += `<span dir="ltr" style="${style}">${escapeHtml(trimmed)}</span>${escapeHtml(token.slice(trimmed.length))}`;
    last = index + token.length;
  }
  return out + escapeHtml(raw.slice(last));
}

const P_STYLE = `margin: 0 0 14px; font-family: ${FONT}; font-size: 16px; line-height: 1.6; color: #374151; text-align: right; direction: rtl;`;

/** "שם שדה: ערך" מקבל שם שדה מודגש; שאר השורות כמו שהן */
const LABEL = /^([^:\n@]{1,30}):(?=\s|$)/;
function renderLine(line: string): string {
  const m = LABEL.exec(line);
  if (!m || /https?/i.test(m[1])) return ltrIsolate(line);
  return `<strong style="font-weight: bold; color: #111827;">${escapeHtml(m[1])}:</strong>${ltrIsolate(line.slice(m[0].length))}`;
}

/** טקסט רגיל לפסקאות: שורה ריקה = פסקה חדשה, שורה חדשה = <br> */
export function textToParagraphs(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.replace(/^\n+|\n+$/g, ""))
    .filter((block) => block.trim() !== "")
    .map((block) => `<p dir="rtl" style="${P_STYLE}">${block.split("\n").map(renderLine).join("<br>")}</p>`)
    .join("");
}

export type EmailButton = { label: string; url: string };

/** מעטפת מלאה: מסמך HTML ב-RTL עם כרטיס מרכזי, ואופציונלית כפתור + קישור גיבוי */
export function renderEmailHtml(opts: { title: string; bodyHtml: string; button?: EmailButton }): string {
  // כפתור בשורה נפרדת; מתחתיו רווח של 12px (שורת רווח בטבלה, לא margin: Outlook מתעלם מ-margin על טבלאות), אחר כך שורת ההסבר,
  // ואחריה הכתובת בשורה נפרדת ב-LTR. כל טבלה ותא נושאים dir/align/direction/text-align (ראו בדיקת המבנה)
  const RTL_CELL = `dir="rtl" align="right"`;
  const RTL_STYLE = "direction: rtl; text-align: right;";
  const button = opts.button
    ? `<table role="presentation" ${RTL_CELL} border="0" cellpadding="0" cellspacing="0" style="${RTL_STYLE}">` +
      `<tr><td ${RTL_CELL} bgcolor="#1f5f55" style="background-color: #1f5f55; border-radius: 8px; ${RTL_STYLE}"><a href="${escapeHtml(opts.button.url)}" style="display: inline-block; padding: 12px 28px; font-family: ${FONT}; font-size: 16px; font-weight: bold; color: #ffffff; text-decoration: none; border-radius: 8px;">${escapeHtml(opts.button.label)}</a></td></tr>` +
      `<tr><td ${RTL_CELL} height="12" style="height: 12px; line-height: 12px; font-size: 12px; mso-line-height-rule: exactly; ${RTL_STYLE}">&nbsp;</td></tr>` +
      `<tr><td ${RTL_CELL} style="font-family: ${FONT}; font-size: 13px; line-height: 1.5; color: #666666; ${RTL_STYLE}">אם הכפתור אינו נפתח, ניתן להעתיק את הכתובת הבאה לדפדפן:</td></tr>` +
      `<tr><td ${RTL_CELL} style="font-family: ${FONT}; font-size: 13px; line-height: 1.5; color: #666666; padding-bottom: 12px; ${RTL_STYLE}"><span dir="ltr" style="${URL_LTR_STYLE}">${escapeHtml(opts.button.url)}</span></td></tr></table>`
    : "";
  return `<!DOCTYPE html>
<html lang="he" dir="rtl" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8">
<meta name="x-apple-disable-message-reformatting">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(opts.title)}</title>
</head>
<body dir="rtl" lang="he" bgcolor="#ffffff" style="margin: 0; padding: 0; background-color: #ffffff; direction: rtl; text-align: right;">
<div dir="rtl" lang="he" align="right" style="direction: rtl; text-align: right;">
<table role="presentation" dir="rtl" align="right" width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#ffffff" style="width: 100%; max-width: 640px; background-color: #ffffff; direction: rtl; text-align: right;">
<tr><td dir="rtl" align="right" bgcolor="#ffffff" style="padding: 20px; background-color: #ffffff; text-align: right; direction: rtl; font-family: ${FONT};">${opts.bodyHtml}${button}</td></tr>
</table>
</div>
</html>`;
}

/** קיצור: טקסט רגיל (אותו טקסט שנשלח כ-plain) למסמך HTML מלא */
export function renderTextEmail(title: string, text: string, button?: EmailButton): string {
  return renderEmailHtml({ title, bodyHtml: textToParagraphs(text), button });
}

/** חלופת plain text: סימן RTL בתחילת כל שורה עם עברית, כדי שלקוחות טקסט-בלבד יציגו אותה מימין גם כשהשורה מתחילה בלועזית */
export function rtlPlainText(text: string): string {
  if (!/[֐-׿]/.test(text)) return text;
  return text.replace(/^(?=\S)/gm, "‏");
}
