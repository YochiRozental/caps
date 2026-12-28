import { escapeHtml, renderEmailHtml, textToParagraphs } from "@/lib/email-template";
import type { EmailMessage } from "@/lib/email";

/** בידוד משמאל-לימין: בתוך טקסט עברי הסולמית והכוכבית לא יזוזו לצד הלא נכון */
const LRI = "⁦";
const PDI = "⁩";

export function entryCodeEmail(params: { to: string; name: string; code: string }): EmailMessage {
  const { to, name, code } = params;
  const subject = "קוד הכניסה לקפסולה";
  const before = `שלום ${name},\n\nקוד הכניסה לקפסולה:`;
  const after = "שמרו את הקוד לעצמכם ואל תעבירו אותו לאחרים.\n\nבברכה,\nהקפסולה";
  const codeHtml = `<p dir="ltr" style="margin: 0 0 14px; font-family: Consolas, 'Courier New', monospace; font-size: 30px; font-weight: bold; letter-spacing: 4px; color: #1f5f55; text-align: right; direction: ltr;">${escapeHtml(code)}</p>`;
  return {
    to,
    subject,
    text: `${before}\n${LRI}${code}${PDI}\n\n${after}`,
    html: renderEmailHtml({ title: subject, bodyHtml: textToParagraphs(before) + codeHtml + textToParagraphs(after) }),
  };
}
