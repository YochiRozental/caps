import { getEntryCodeSafe } from "@/lib/entry-code";
/** הקראת קוד הכניסה בטלפון */
export const ENTRY_CODE_INTRO = "הקוד לכניסה לקפסולה הינו";

const NAMES: Record<string, string> = { "#": "סולמית", "*": "כוכבית" };

/**
 * שמות האותיות באנגלית בכתיב עברי מנוקד, כי ההקראה היא בעברית. הניקוד מבדיל בין A (אֵיי) ל-I (אַיי).
 * בלי גרש: הוא נמחק לפני ההקראה, ולכן G ו-J נכתבים ב"דז".
 */
const LETTERS: Record<string, string> = {
  a: "אֵיי", b: "בִּי", c: "סִי", d: "דִּי", e: "אִי", f: "אֶף", g: "דְזִי", h: "אֵייטְשׁ", i: "אַיי", j: "דְזֵיי", k: "קֵיי", l: "אֶל", m: "אֶם",
  n: "אֶן", o: "אוֹ", p: "פִּי", q: "קְיוּ", r: "אָר", s: "אֶס", t: "טִי", u: "יוּ", v: "וִי", w: "דָּאבֶּלְיוּ", x: "אֶקְס", y: "וַואי", z: "זֶד",
};

function spokenChar(c: string): string {
  const letter = LETTERS[c.toLowerCase()];
  if (!letter) return NAMES[c] ?? c;
  return `אות ${c === c.toLowerCase() ? "קטנה" : "גדולה"} ${letter}`;
}

/** תו אחר תו, מופרדים בפסיק כדי שיישמעו בנפרד. ימות אינה מקריאה # ו-* כטקסט, ולכן נאמר שמם */
export const spokenEntryCode = (code: string) => [...code].map(spokenChar).join(", ");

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
