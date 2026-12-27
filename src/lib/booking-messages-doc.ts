import { BOOKING_MESSAGES, MESSAGE_CODES, renderMessage, type MessageCategory, type MessageCode, type MessageParams } from "@/lib/booking-messages";

/**
 * יוצר את docs/booking-messages.md מתוך הקטלוג המרכזי (booking-messages.ts). התיעוד נגזר מהקוד בלבד ואינו מקור הודעות:
 * לשינוי ניסוח עורכים את הקטלוג ומריצים `npm run docs:messages`. בדיקה (booking-messages.test.ts) נכשלת אם הקובץ אינו מסונכרן.
 */

const CATEGORY_TITLES: Record<MessageCategory, string> = {
  account: "חשבון והרשאות",
  availability: "זמינות ושעות פעילות",
  rooms: "חדרים ותפוסה",
  packages: "כרטיסיות ויתרות",
  payments: "תשלומים והחזקות",
  sessions: "משמרות וחידושים",
  general: "שגיאות כלליות",
};

/** ערכי דוגמה שמוחלפים אחר כך בשם הפרמטר, כדי שההודעות הדינמיות יוצגו עם {שם} */
const NUMERIC = { min: 70001, max: 70002, minutes: 70003, step: 70004 } as const;

function variants(code: MessageCode, audience: "client" | "ivr"): string[] {
  const out: string[] = [];
  for (const context of ["booking", "package", "session"]) for (const workshop of [false, true]) {
    for (const canPayCash of [false, true]) {
      for (const withNote of [false, true]) {
        const params: MessageParams = { ...NUMERIC, hours: "{hours}", note: withNote ? "{note}" : undefined, workshop, canPayCash, context };
        let text = renderMessage(code, audience, params);
        for (const [name, value] of Object.entries(NUMERIC)) text = text.split(String(value)).join(`{${name}}`);
        if (!out.includes(text)) out.push(text);
      }
    }
  }
  return out;
}

const cell = (s: string) => s.replace(/\|/g, "\|");

export function renderMessagesDoc(): string {
  const lines: string[] = [
    "# הודעות מניעת הזמנות ורכישות",
    "",
    "> **קובץ זה נוצר אוטומטית מ-`src/lib/booking-messages.ts` ואין לערוך אותו ידנית.**",
    "> לשינוי ניסוח יש לערוך את הקטלוג ולהריץ `npm run docs:messages`. בדיקה אוטומטית נכשלת אם הקובץ אינו תואם לקוד.",
    "",
    "פרמטרים דינמיים מסומנים ב-`{שם}` (למשל `{max}` מגיע מהקבוע הקיים בקוד). ניסוח טלפוני (IVR) מוגדר רק כשיש בו צורך.",
    "",
    `סה"כ ${MESSAGE_CODES.length} הודעות.`,
    "",
  ];
  for (const category of Object.keys(CATEGORY_TITLES) as MessageCategory[]) {
    const codes = MESSAGE_CODES.filter((c) => (BOOKING_MESSAGES[c] as { category: MessageCategory }).category === category);
    lines.push(`## ${CATEGORY_TITLES[category]} (${codes.length})`, "", "| קוד | הודעה | ניסוח טלפוני |", "|---|---|---|");
    for (const code of codes) {
      const client = variants(code, "client").map(cell).join("<br>");
      const ivr = (BOOKING_MESSAGES[code] as { ivr?: unknown }).ivr ? variants(code, "ivr").map(cell).join("<br>") : "";
      lines.push(`| \`${code}\` | ${client} | ${ivr} |`);
    }
    lines.push("");
  }
  return lines.join("\n");
}
