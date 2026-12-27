import { getEntryCodeSafe } from "@/lib/entry-code";
/** הקראת קוד הכניסה בטלפון */
export const ENTRY_CODE_INTRO = "הקוד לכניסה לקפסולה הינו";

const NAMES: Record<string, string> = { "#": "סולמית", "*": "כוכבית" };

/** תו אחר תו, מופרדים בפסיק כדי שיישמעו בנפרד. ימות אינה מקריאה # ו-* כטקסט, ולכן נאמר שמם */
export const spokenEntryCode = (code: string) => [...code].map((c) => NAMES[c] ?? c).join(", ");

/** ההודעה והקוד העדכני מהמסד; מחרוזת ריקה כשלא הוגדר קוד או שהקריאה נכשלה */
export async function entryCodeSpeech(): Promise<string> {
  const code = await getEntryCodeSafe();
  return code ? `${ENTRY_CODE_INTRO}, ${spokenEntryCode(code)}` : "";
}

/** להשמעה רק אחרי שההזמנה הושלמה בהצלחה */
export async function sayEntryCode(d: { say(text: string): unknown }): Promise<void> {
  const speech = await entryCodeSpeech();
  if (speech) d.say(speech);
}
