/**
 * מגבלות ההזמנה של שבת ויום טוב (לשרת בלבד, ראו times.ts). חלות על כולם, כולל מנהל:
 *  - בערב שבת/חג ההזמנה חייבת להסתיים עד 12:00.
 *  - בשבת וביום טוב אין הזמנות.
 *  - במוצאי שבת/חג אפשר להזמין החל מהשעה העגולה הראשונה שאחרי היציאה (בכפוף לשעות הפעילות).
 */
import { msg, type MessageRef } from "@/lib/booking-messages";
import { jerusalemTodayIso, jerusalemWallInstant } from "@/lib/jerusalem-time";
import {
  activityMatches,
  hoursRejection,
  jerusalemParts,
  limitDay,
  resolveDay,
  type BookingTrack,
  type DayLimit,
  type HoursWindow,
  type ResolvedDay,
} from "@/lib/opening-hours";
import { addDays, weekdayOf } from "@/lib/shifts/calendar";
import { closureOfDate, isHolyDate, type Closure } from "@/lib/shabbat/times";

export const EREV_LATEST_END_MINUTES = 12 * 60;

const HOUR = 60 * 60_000;
/** ירושלים בהפרש שעות שלם מ-UTC, ולכן עיגול לשעה ב-UTC הוא עיגול לשעה בירושלים */
const firstRoundHourAfter = (closure: Closure) => new Date(Math.ceil(closure.end.getTime() / HOUR) * HOUR);

/** הטווח החסום להזמנות סביב סגירה: מ-12:00 בערב השבת/החג ועד השעה העגולה שאחרי היציאה */
function blockedRange(closure: Closure) {
  return {
    from: jerusalemWallInstant(addDays(closure.firstDate, -1), EREV_LATEST_END_MINUTES),
    until: firstRoundHourAfter(closure),
  };
}

/** האם הזמנה (טווח רגעים) מתנגשת בשבת/חג. מחזיר את הודעת הדחייה או null. כשל בחישוב = דחייה */
export function shabbatViolation(start: Date, end: Date): MessageRef | null {
  try {
    const from = jerusalemTodayIso(start);
    const to = addDays(jerusalemTodayIso(end), 1);
    if (addDays(from, 7) < to) return msg("SHABBAT_CLOSED"); // טווח ארוך משבוע מכיל שבת
    // לא לולאת for עם addDays בסעיף הקידום: הדחיסה של Next משאירה שם קריאה לא מקושרת ("addDays is not defined")
    // והשרת דוחה כל הזמנה. הבדיקות רצות בלי build ולכן לא תופסות את זה
    let next = from;
    while (next <= to) {
      const date = next;
      next = addDays(date, 1);
      if (!isHolyDate(date)) continue;
      const closure = closureOfDate(date);
      const blocked = blockedRange(closure);
      if (!(start < blocked.until && end > blocked.from)) continue;
      if (end <= closure.start) return msg("EREV_EARLY_END");
      if (start >= closure.end) return msg("MOTZAEI_NOT_YET", { from: timeOf(blocked.until) });
      return msg(closure.kind === "CHAG" ? "CHAG_CLOSED" : "SHABBAT_CLOSED");
    }
    return null;
  } catch (error) {
    console.error("[shabbat] booking check failed, rejecting", error instanceof Error ? error.message : "unknown");
    return msg("CLOSURE_UNKNOWN");
  }
}

const timeOf = (instant: Date) => {
  const { minutes } = jerusalemParts(instant);
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:00`;
};

/** מגבלת השבת/החג על יום שלם (לתצוגת שעות הפעילות), או null ביום רגיל */
export function dayLimit(date: string): DayLimit | null {
  try {
    const tomorrow = addDays(date, 1);
    if (isHolyDate(date)) {
      const closure = closureOfDate(date);
      if (date !== closure.lastDate) return { kind: "CLOSED", note: weekdayOf(date) === 6 ? "שבת" : "יום טוב" };
      return { kind: "MOTZAEI", note: closure.kind === "CHAG" ? "מוצאי חג" : "מוצאי שבת", earliestStartMinutes: jerusalemParts(firstRoundHourAfter(closure)).minutes };
    }
    if (!isHolyDate(tomorrow)) return null;
    const kind = closureOfDate(tomorrow).kind;
    return { kind: "EREV", note: kind === "CHAG" ? "ערב חג" : "ערב שבת", latestEndMinutes: EREV_LATEST_END_MINUTES };
  } catch (error) {
    console.error("[shabbat] day limit failed, closing the day", error instanceof Error ? error.message : "unknown");
    return { kind: "CLOSED", note: "לא זמין כרגע" };
  }
}

/** שעות היום כפי שניתן להזמין בפועל: שעות הפעילות (הגדרות הניהול) אחרי מגבלות שבת וחג */
export function resolveBookingDay(windows: HoursWindow[], date: string): ResolvedDay {
  return limitDay(resolveDay(windows, date), dayLimit(date));
}

/**
 * סיבת הדחייה שמוצגת להזמנה, או null. מה שנדחה נקבע רק ב-shabbatViolation וב-hoursRejection; כאן נבחרת ההודעה,
 * באותו סדר כמו במסך ההזמנה (startTimeReason): יום סגור ← אין למשתמש אף שעה בתאריך ← ערב/מוצאי שבת וחג ← מחוץ לשעות.
 * מנהל פטור משעות ומסלול ולכן מקבל את הסיבה המקורית.
 */
export function bookingRejection(
  all: HoursWindow[],
  start: Date,
  end: Date,
  source: string,
  track?: BookingTrack,
): MessageRef | null {
  const rejection = shabbatViolation(start, end) ?? hoursRejection(all, start, end, source, track);
  if (!rejection || source === "ADMIN" || !track) return rejection;
  const day = resolveBookingDay(all, jerusalemTodayIso(start));
  if (day.closed || day.windows.some((w) => activityMatches(w.activity, track))) return rejection;
  return msg(track === "FAMILIES" ? "ACCOUNT_SETUP_PENDING" : "NO_ACTIVITY_DAY");
}
