/** הקראת קוד הכניסה בטלפון */
export const ENTRY_CODE_INTRO = "הקוד לכניסה לקפסולה הינו";

const NAMES: Record<string, string> = { "#": "סולמית", "*": "כוכבית" };

/** תו אחר תו, מופרדים בפסיק כדי שיישמעו בנפרד. ימות אינה מקריאה # ו-* כטקסט, ולכן נאמר שמם */
export const spokenEntryCode = (code: string) => [...code].map((c) => NAMES[c] ?? c).join(", ");
