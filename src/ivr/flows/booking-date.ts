/**
 * תאריך שהוקש כיום וחודש. האתר מתיר כל תאריך מהיום ואילך, ולכן תאריך עתידי בשנה הנוכחית מתקבל כמו שהוא.
 * תאריך שכבר עבר לא מועבר לשנה הבאה, מלבד מעבר שנה: כשהמועד בשנה הבאה קרוב להיום יותר מהמועד שעבר
 * (למשל 5 בינואר שמוקש בדצמבר). null = אין תאריך כזה.
 */
export function resolveDayMonth(raw: string, today: string): { iso: string } | { past: true } | null {
  const day = Number(raw.slice(0, 2));
  const month = Number(raw.slice(2));
  const year = Number(today.slice(0, 4));
  const inYear = (y: number) => {
    const at = new Date(Date.UTC(y, month - 1, day));
    return at.getUTCMonth() === month - 1 && at.getUTCDate() === day ? at.toISOString().slice(0, 10) : null;
  };
  const current = inYear(year);
  if (current && current >= today) return { iso: current };
  const next = inYear(year + 1);
  const gap = (iso: string) => Math.abs(Date.parse(`${iso}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  if (next && gap(next) < (current ? gap(current) : 183)) return { iso: next };
  return current ? { past: true } : null;
}
