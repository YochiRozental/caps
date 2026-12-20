import type { Msg } from "yemot-router2";
import { jerusalemParts, WEEKDAY_LABELS } from "@/lib/opening-hours";

/** תווים שימות אינה מקבלת בהקראה (וגם = שמפריד בפרוטוקול). מוחלפים ברווח כדי שלא לחבר מספרים */
const INVALID = /[.\-="&|\n\r]+/g;
const CHUNK = 250;

export function clean(value: string): string {
  return value.replace(/['׳״]/g, "").replace(INVALID, " ").replace(/\s+/g, " ").trim();
}

/** טקסט להודעות TTS. טקסט ארוך מפוצל בין מילים */
export function toMessages(value: string): Msg[] {
  const words = clean(value).split(" ");
  const chunks: string[] = [];
  let current = "";
  for (const word of words) {
    if (current && current.length + word.length + 1 > CHUNK) {
      chunks.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  if (current) chunks.push(current);
  return chunks.map((data) => ({ type: "text", data, removeInvalidChars: true }) as Msg);
}

const CHARS: Record<string, string> = { " ": "רווח", ".": "נקודה", "@": "כרוכית", "-": "מקף", _: "קו תחתון", "+": "פלוס", "'": "גרש", '"': "גרשיים" };

/** איות תו אחר תו, כולל סימנים שההקראה הרגילה מוחקת. פסיק בין התווים כדי שיישמעו בנפרד */
export const spellText = (value: string) => [...value].map((c) => CHARS[c] ?? c).join(", ");

/** ספרה ספרה */
export const spell = (digits: string) => digits.split("").join(" ");

export function money(agorot: number): string {
  const whole = Math.floor(agorot / 100);
  const frac = agorot % 100;
  const shekels = whole === 1 ? "שקל אחד" : `${whole} שקלים`;
  const coins = frac === 1 ? "ואגורה אחת" : `ו${frac} אגורות`;
  return frac ? `${shekels} ${coins}` : shekels;
}

export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const hours = h === 0 ? "" : h === 1 ? "שעה" : h === 2 ? "שעתיים" : `${h} שעות`;
  const mins = m === 0 ? "" : m === 1 ? "דקה" : `${m} דקות`;
  if (hours && mins) return `${hours} ו${mins}`;
  return hours || mins || "אפס שעות";
}

/** פועל לפי יחיד ורבים: "תנוכה שעה", "ינוכו שעתיים" */
export function counted(minutes: number, singular: string, plural: string): string {
  return `${minutes === 60 || minutes === 1 ? singular : plural} ${duration(minutes)}`;
}

/** שעון ירושלים תמיד, בלי תלות באזור הזמן של השרת */
export function timeOfDay(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} ו${m} דקות` : `${h}`;
}

export function clock(at: Date): string {
  return timeOfDay(jerusalemParts(at).minutes);
}

export function date(at: Date): string {
  const [, month, day] = jerusalemParts(at).date.split("-").map(Number);
  return `${day} לחודש ${month}`;
}

export function dayAndDate(at: Date): string {
  return `יום ${WEEKDAY_LABELS[jerusalemParts(at).weekday]} ${date(at)}`;
}

export const when = (at: Date) => `${dayAndDate(at)} בשעה ${clock(at)}`;
