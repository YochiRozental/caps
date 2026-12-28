/**
 * זמני שבת ויום טוב בקפסולה (מודיעין עילית, לוח ארץ ישראל). המקור היחיד לאתר, להזמנות ולקו הטלפוני.
 * החישוב מקומי לגמרי (ספריית @hebcal/core), בלי API חיצוני ובלי עדכון ידני.
 *
 * ‼ לשרת בלבד: @hebcal/core ברישיון GPL ואסור שייכנס לקוד הדפדפן (נאכף בבדיקה).
 *
 * כללים (החלטה עסקית):
 *  - כניסה: 40 דקות לפני השקיעה של הערב, לפי השקיעה בגובה פני הים (המוקדמת).
 *  - יציאה: 72 דקות אחרי השקיעה (רבנו תם), לפי השקיעה בגובה העיר (המאוחרת). שני הצדדים לחומרא.
 *  - ימים אסורים רצופים (שבת וחג צמודים) הם סגירה אחת, בלי פתיחה ביניהם.
 */
import { flags, HDate, HebrewCalendar, Location, Zmanim } from "@hebcal/core/dist/esm/index";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { addDays, weekdayOf } from "@/lib/shifts/calendar";

export const CANDLE_LIGHTING_MINUTES = 40;
export const HAVDALAH_MINUTES = 72;

const ELEVATION_METERS = 300;
const MODIIN_ILLIT = new Location(31.9322, 35.0417, true, "Asia/Jerusalem", "Modiin Illit", "IL", undefined, ELEVATION_METERS);
const MINUTE = 60_000;
/** רצף אסור ארוך מזה אינו קיים בלוח (המרבי 3 ימים): הגנה מפני לולאה בתקלה בספרייה */
const MAX_RUN_DAYS = 4;

export type HolyKind = "SHABBAT" | "CHAG" | "SHABBAT_CHAG";

export interface Closure {
  /** רגע כניסת השבת/החג */
  start: Date;
  /** רגע היציאה (השנייה הזו כבר פתוחה) */
  end: Date;
  /** היום האסור הראשון והאחרון (YYYY-MM-DD בירושלים); ערב השבת/החג הוא היום שלפני firstDate */
  firstDate: string;
  lastDate: string;
  kind: HolyKind;
  /** שמות החגים ברצף (באנגלית, כפי שהספרייה מחזירה), לבחירת נוסח */
  holidays: string[];
}

const localDate = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/** שמות ימי הטוב (איסור מלאכה) של התאריך לפי לוח ארץ ישראל; ריק = לא יום טוב */
export function chagNames(iso: string): string[] {
  const events = HebrewCalendar.getHolidaysOnDate(new HDate(localDate(iso)), true) ?? [];
  return events.filter((e) => e.getFlags() & flags.CHAG).map((e) => e.getDesc());
}

/** שבת או יום טוב */
export function isHolyDate(iso: string): boolean {
  return weekdayOf(iso) === 6 || chagNames(iso).length > 0;
}

function sunset(iso: string, useElevation: boolean): number {
  const at = new Zmanim(MODIIN_ILLIT, localDate(iso), useElevation).sunset().getTime();
  if (!Number.isFinite(at)) throw new Error(`sunset unavailable for ${iso}`);
  return at;
}

const cache = new Map<string, Closure>();

/** הסגירה הרצופה שהתאריך (האסור) שייך אליה */
export function closureOfDate(iso: string): Closure {
  const cached = cache.get(iso);
  if (cached) return cached;
  if (!isHolyDate(iso)) throw new Error(`${iso} is not Shabbat or Yom Tov`);
  let first = iso;
  let last = iso;
  const days = () => (localDate(last).getTime() - localDate(first).getTime()) / (24 * 60 * MINUTE) + 1;
  while (days() <= MAX_RUN_DAYS && isHolyDate(addDays(first, -1))) first = addDays(first, -1);
  while (days() <= MAX_RUN_DAYS && isHolyDate(addDays(last, 1))) last = addDays(last, 1);
  if (days() > MAX_RUN_DAYS) throw new Error(`holy run too long around ${iso}`);

  const dates: string[] = [];
  for (let d = first; d <= last; d = addDays(d, 1)) dates.push(d);
  const holidays = dates.flatMap(chagNames);
  const shabbat = dates.some((d) => weekdayOf(d) === 6);
  const closure: Closure = {
    // עיגול לדקה לחומרא: כניסה כלפי מטה, יציאה כלפי מעלה
    start: new Date(Math.floor((sunset(addDays(first, -1), false) - CANDLE_LIGHTING_MINUTES * MINUTE) / MINUTE) * MINUTE),
    end: new Date(Math.ceil((sunset(last, true) + HAVDALAH_MINUTES * MINUTE) / MINUTE) * MINUTE),
    firstDate: first,
    lastDate: last,
    kind: holidays.length === 0 ? "SHABBAT" : shabbat ? "SHABBAT_CHAG" : "CHAG",
    holidays,
  };
  if (cache.size > 2000) cache.clear();
  for (const d of dates) cache.set(d, closure);
  return closure;
}

/** הסגירה הפעילה ברגע נתון, או null. זורק אם החישוב נכשל (המשתמשים ב-currentClosure נכשלים סגור) */
export function closureAt(now: Date): Closure | null {
  const today = jerusalemTodayIso(now);
  for (const date of [today, addDays(today, 1)]) {
    if (!isHolyDate(date)) continue;
    const closure = closureOfDate(date);
    if (now >= closure.start && now < closure.end) return closure;
  }
  return null;
}

/** הסגירה הבאה שעוד לא התחילה */
export function nextClosure(now: Date): Closure {
  let date = jerusalemTodayIso(now);
  for (let i = 0; i < 14; i++, date = addDays(date, 1)) {
    if (!isHolyDate(date)) continue;
    const closure = closureOfDate(date);
    if (closure.start > now) return closure;
  }
  throw new Error("no closure found in the coming two weeks");
}

export type ClosureState =
  | { closed: false }
  /** closure = null: החישוב נכשל, ונשארים סגורים */
  | { closed: true; closure: Closure | null };

/** האם האתר והקו סגורים עכשיו. כשל בחישוב = סגור (לעולם לא פתוח בטעות בשבת) */
export function currentClosure(now: Date = new Date()): ClosureState {
  try {
    const closure = closureAt(now);
    return closure ? { closed: true, closure } : { closed: false };
  } catch (error) {
    console.error("[shabbat] closure calculation failed, staying closed", error instanceof Error ? error.message : "unknown");
    return { closed: true, closure: null };
  }
}
