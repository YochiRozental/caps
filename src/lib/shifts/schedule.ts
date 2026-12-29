import type { PrismaClient, RoomKey } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { blockingAppointmentWhere } from "@/lib/booking";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { msg, renderMessage } from "@/lib/booking-messages";
import { hoursRejection, resolveDay } from "@/lib/opening-hours";
import { bookingRejection, shabbatViolation } from "@/lib/shabbat/rules";
import { isHolyDate } from "@/lib/shabbat/times";
import { loadWindows, trackForUser } from "@/lib/opening-hours-db";
import { CONFLICTING_ROOM_KEYS, ROOM_KEYS } from "@/lib/rooms";
import { ensureRooms } from "@/lib/rooms-db";
import {
  parseIso,
  weekdayOf,
  occurrenceDatesBetween,
  occurrencePriceAgorot,
  occurrenceTimes,
  periodKeyOf,
  validateStartDate,
  SHIFT_WEEKDAYS,
  addDays,
} from "@/lib/shifts/calendar";
import { requireActiveWindow } from "@/lib/shifts/windows-db";
import { groupKey, planSessions12 } from "@/lib/shifts/sessions12";
import { windowPriceFor, type ShiftWindowDef } from "@/lib/shifts/windows";
import { ShiftError, type ShiftConflict } from "@/lib/shifts/errors";

/**
 * תכנון משמרת קבועה (היצירה עצמה ברכישה: purchase.ts). כל מופע הוא Appointment מאושר (source = SHIFT), ולכן מנגנון הזמינות וההתנגשויות הקיים
 * (blockingAppointmentWhere + נעילת ה-advisory של אזור החדר) חל עליו כמות שהוא: הזמנות רגילות, החזקות פעילות ומשמרות
 * אחרות חוסמות, והבדיקה והיצירה אטומיות תחת אותה נעילה. הבדיקה בממשק (preview) היא הצעה בלבד.
 */

export interface PlannedOccurrence {
  date: string;
  /** מפתח החיוב (YYYY-MM של מועד החיוב) של תקופת החיוב שבה חל המופע */
  month: string;
  startTime: Date;
  endTime: Date;
  priceAgorot: number;
  /** יום שנסגר במפורש ע"י ההנהלה (חג): במודל 12 המפגשים המועד נדחה ואינו נספר */
  skipReason?: string;
  /** מודל 12 המפגשים: מספר המפגש הזכאי (1..12) */
  sessionNumber?: number;
}

export interface ShiftPlan {
  occurrences: PlannedOccurrence[];
  conflicts: ShiftConflict[];
  startDate: string;
  endDate: string;
  /** המחיר ל-4 מפגשים של המשמרת (תמונת מצב ליצירה) */
  monthlyPriceAgorot: number;
  /** שלוש שורות הפריסה הפנימיות (S1..S3), כולן במסגרת העסקה האחת */
  groups: { month: string; dueDate: string; count: number; amountAgorot: number; isFirst: boolean }[];
  /** המחיר הכולל ל-12 המפגשים */
  totalAgorot: number;
}

export interface PlanInput {
  userId: string;
  roomKey: RoomKey;
  weekday: number;
  windowId: string;
  startDate: string;
  now?: Date;
  /** שינוי מאושר של משמרת קיימת רשאי להמשיך להשתמש במשמרת שהושבתה מאז (לא מזמינים אותה מחדש ללקוחות) */
  allowInactiveWindow?: boolean;
  /**
   * מחיר חודשי לתמחור המופעים, במקום מחיר המשמרת הנוכחי (ראו decideShiftRequest): שינוי מאושר שאינו כולל מעבר
   * מפורש למשמרת אחרת ממשיך לתמחר לפי המחיר שהלקוח כבר התחייב אליו, גם אם מחיר המשמרת עצמה נערך מאז.
   */
  priceOverrideAgorot?: number;
}

/**
 * תכנון משמרת חדשה: 12 מפגשים זכאים מתאריך ההתחלה. התשלום הוא עסקה אחת על המחיר הכולל; שלוש הקבוצות של 4 נשמרות כשורות
 * פריסה פנימיות (לדוחות ולהחזרים). חג נדחה ומאריך את המשמרת. לא כולל זמינות החדר.
 */
export async function buildPlan(input: PlanInput, db: PrismaClient = defaultDb): Promise<ShiftPlan> {
  const { startDate, now = new Date() } = input;
  const today = jerusalemTodayIso(now);
  const startError = validateStartDate(startDate, today);
  if (startError) throw new ShiftError(startError, "INVALID");
  const planned = await planSessions12({ userId: input.userId, roomKey: input.roomKey, weekday: input.weekday, windowId: input.windowId, from: startDate, allowInactiveWindow: input.allowInactiveWindow, priceOverrideAgorot: input.priceOverrideAgorot }, db);
  const price = planned.window.monthlyPriceAgorot;
  const occurrences: PlannedOccurrence[] = planned.occurrences.map((o) => ({ date: o.date, month: o.month, startTime: o.startTime, endTime: o.endTime, priceAgorot: o.priceAgorot, skipReason: o.skipReason, sessionNumber: o.sessionNumber }));
  const live = occurrences.filter((o) => !o.skipReason);
  const groups = [1, 2, 3].map((g) => {
    const count = live.filter((o) => o.month === groupKey(g)).length;
    return { month: groupKey(g), dueDate: today, count, amountAgorot: price, isFirst: g === 1 };
  });
  return { occurrences, conflicts: planned.conflicts, startDate, endDate: planned.endDate, monthlyPriceAgorot: price, groups, totalAgorot: price * groups.length };
}

/**
 * ליבת התכנון, גם למשמרת קיימת בשינוי מאושר (מופעים חדשים מתאריך מסוים ועד סוף התקופה המקורית): תאריכים ביום השבוע,
 * שעות פעילות, מסלול המשתמש, ימים סגורים. ללא בדיקת זמינות החדר.
 */
export async function planOccurrences(
  input: Omit<PlanInput, "startDate"> & { from: string; to: string; /** תאריך ההתחלה המקורי של המשמרת (קובע את תקופות החיוב) */ startDate: string },
  db: PrismaClient = defaultDb
): Promise<{ occurrences: PlannedOccurrence[]; conflicts: ShiftConflict[]; window: ShiftWindowDef }> {
  const { userId, roomKey, weekday, windowId, from, to, startDate, allowInactiveWindow, priceOverrideAgorot } = input;

  if (!ROOM_KEYS.includes(roomKey)) throw new ShiftError(msg("ROOM_INVALID"), "INVALID");
  if (!SHIFT_WEEKDAYS.includes(weekday as (typeof SHIFT_WEEKDAYS)[number])) throw new ShiftError(msg("SESSION_WEEKDAY_INVALID"), "INVALID");

  await ensureRooms();
  const room = await db.room.findUnique({ where: { key: roomKey } });
  if (!room || !room.active) throw new ShiftError(msg("ROOM_UNAVAILABLE"), "INVALID");

  const track = await trackForUser(userId);
  if (!track) throw new ShiftError(msg("ACCOUNT_SETUP_PENDING"), "INVALID");

  const baseWindow = await requireActiveWindow(windowId, db, { allowInactive: allowInactiveWindow });
  // חדר סדנאות מתומחר במחיר חודשי נפרד; מכאן והלאה monthlyPriceAgorot של המשמרת הוא המחיר החל על החדר שנבחר
  const shiftWindow: ShiftWindowDef = { ...baseWindow, monthlyPriceAgorot: windowPriceFor(baseWindow, roomKey) };
  const windows = await loadWindows();
  const conflicts: ShiftConflict[] = [];
  const occurrences: PlannedOccurrence[] = occurrenceDatesBetween(from, to, weekday).map((date) => {
    const { startTime, endTime } = occurrenceTimes(date, shiftWindow);
    const occ: PlannedOccurrence = {
      date,
      month: periodKeyOf(startDate, date),
      startTime,
      endTime,
      priceAgorot: occurrencePriceAgorot(priceOverrideAgorot ?? shiftWindow.monthlyPriceAgorot, startDate, weekday, date),
    };
    const day = resolveDay(windows, date);
    const holy = shabbatViolation(startTime, endTime);
    if (holy) {
      // חג, או ערב חג אחרי 12:00: המפגש נדחה ואינו נספר (כמו סגירה של ההנהלה). משמרת קבועה של שישי אחרי 12:00 אינה אפשרית
      const chag = isHolyDate(date) || (weekday !== 5 && isHolyDate(addDays(date, 1)));
      if (chag) occ.skipReason = isHolyDate(date) ? "חג" : "ערב חג";
      else conflicts.push({ date, reason: renderMessage(bookingRejection(windows, startTime, endTime, "SHIFT", track) ?? holy) });
      return occ;
    }
    if (day.closed) {
      // סגירה מפורשת של תאריך (חריג של מנהל): המופע מדולג והלקוח זכאי לשעה חלופית. יום שבועי סגור: אי אפשר לקבוע משמרת בו
      if (day.source === "exception") occ.skipReason = `יום סגור${day.note ? ` (${day.note})` : ""}`;
      else conflicts.push({ date, reason: renderMessage("DAY_CLOSED") });
      return occ;
    }
    const rejection = hoursRejection(windows, startTime, endTime, "SHIFT", track);
    // לקוח בלי מגדר יכול לקבוע משמרת רק כשכל המפגשים בחלונות משפחות
    if (rejection && track === "FAMILIES") throw new ShiftError(rejection, "INVALID");
    if (rejection) conflicts.push({ date, reason: renderMessage(rejection) });
    return occ;
  });

  if (occurrences.length === 0) throw new ShiftError(msg("SESSION_NO_OCCURRENCES"), "INVALID");
  return { occurrences, conflicts, window: shiftWindow };
}

type Db = Pick<PrismaClient, "appointment">;

/** התנגשויות עם הזמנות מאושרות / החזקות פעילות / משמרות אחרות בחדר (ובחדרים המתנגשים בו) */
export async function findRoomConflicts(db: Db, roomKey: RoomKey, occurrences: PlannedOccurrence[], now: Date): Promise<ShiftConflict[]> {
  const live = occurrences.filter((o) => !o.skipReason);
  if (live.length === 0) return [];
  const from = new Date(Math.min(...live.map((o) => o.startTime.getTime())));
  const to = new Date(Math.max(...live.map((o) => o.endTime.getTime())));
  const rows = await db.appointment.findMany({
    where: {
      ...blockingAppointmentWhere(now),
      room: { key: { in: CONFLICTING_ROOM_KEYS[roomKey] } },
      startTime: { lt: to },
      endTime: { gt: from },
    },
    select: { startTime: true, endTime: true },
  });
  return live
    .filter((o) => rows.some((r) => r.startTime < o.endTime && r.endTime > o.startTime))
    .map((o) => ({ date: o.date, reason: renderMessage("ROOM_TAKEN") }));
}

// ───────────────────────────── זכאות ─────────────────────────────

/** זכאות להזמנת משמרת, נבדקת בצד השרת מול המסד: לקוח מאושר ולא חסום. חוב פתוח אינו חוסם */
export async function assertShiftEligible(userId: string, db: PrismaClient = defaultDb) {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { role: true, status: true, mustChangePassword: true },
  });
  if (!user || user.role !== "CLIENT") throw new ShiftError(msg("CLIENT_ONLY"), "FORBIDDEN");
  if (user.status === "BLOCKED") throw new ShiftError(msg("ACCOUNT_BLOCKED"), "FORBIDDEN");
  if (user.status !== "APPROVED") throw new ShiftError(msg("NOT_APPROVED"), "FORBIDDEN");
}

// ───────────────────────────── יום בשבוע ─────────────────────────────

/**
 * היום בשבוע של משמרת נגזר מתאריך ההתחלה, ולכן תאריך ההתחלה הוא תמיד מועד המפגש הראשון. יום שנשלח במפורש חייב להתאים
 * לתאריך (אחרת INVALID); שבת נדחית בבדיקת היום הקיימת (planOccurrences)
 */
export function shiftWeekdayForStart(startDate: string, requested?: number): number {
  if (!parseIso(startDate)) throw new ShiftError(msg("SESSION_START_DATE_INVALID"), "INVALID");
  const weekday = weekdayOf(startDate);
  if (requested !== undefined && requested !== weekday) throw new ShiftError(msg("SESSION_START_DAY_MISMATCH"), "INVALID");
  return weekday;
}
