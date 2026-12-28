/** סגירת הקו בשבת וביום טוב. הזמנים מהלוגיקה המרכזית (lib/shabbat), אותה של האתר */
import { greetingFor } from "@/lib/shabbat/screen";
import type { Closure } from "@/lib/shabbat/times";

/** בלי נקודה ומקף: ימות אינה מקבלת אותם בהקראה. closure = null: החישוב נכשל, ונשארים סגורים */
export function closureSpeech(closure: Closure | null): string {
  const g = greetingFor(closure);
  return `${g.title}, הקו סגור ${g.during}, ${g.back.replace(/\.$/, "")}`;
}
