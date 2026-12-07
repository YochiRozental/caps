import { CONFLICTING_ROOM_KEYS } from "@/lib/rooms";
import type { RoomKey } from "@/generated/prisma/client";

/** הקליניקות שנכללות בבחירה אוטומטית: 1–4 בלבד, בסדר מספרי. ללא חדר הסדנאות וללא החדר המשולב */
export const AUTO_PICK_ROOM_KEYS: RoomKey[] = ["ROOM1", "ROOM2", "ROOM3", "ROOM4"];

/** הזמנה חוסמת (מאושרת או החזקה פעילה) כפי שמחזירה שאילתת הזמינות הקיימת, כולל חדר משולב */
export type BlockingBooking = { roomKey: RoomKey; startTime: Date; endTime: Date };

export type ClinicRank = {
  roomKey: RoomKey;
  /** 1 = משתלבת בדיוק בין שתי הזמנות, 2 = צמודה להזמנה, 3 = יש הזמנות באותו יום (פער), 4 = אין הזמנות באותו יום */
  tier: 1 | 2 | 3 | 4;
  /** הפער הקטן ביותר (בדקות) לשכנה הקרובה באותו יום; Infinity כשאין שכנות */
  minGapMinutes: number;
  /** סך הדקות המוזמנות בקליניקה באותו יום (כולל הזמנות חדר משולב החוסמות אותה) */
  bookedMinutes: number;
};

const MINUTE = 60_000;

function overlaps(b: BlockingBooking, start: Date, end: Date) {
  return b.startTime < end && b.endTime > start;
}

/** הזמנות החוסמות קליניקה: שלה עצמה והזמנות חדר משולב החופפות אליה (אותה מפת התנגשויות של מנגנון הזמינות) */
function blockersOf(roomKey: RoomKey, all: BlockingBooking[]) {
  const keys = CONFLICTING_ROOM_KEYS[roomKey];
  return all.filter((b) => keys.includes(b.roomKey));
}

/** האם הקליניקה פנויה לאורך כל הטווח המבוקש */
export function isClinicFree(roomKey: RoomKey, all: BlockingBooking[], start: Date, end: Date) {
  return !blockersOf(roomKey, all).some((b) => overlaps(b, start, end));
}

/**
 * מדרג קליניקה פנויה. `sameDay` = ההזמנות באותו יום (שעון ירושלים) בלבד.
 * שכנה קודמת = ההזמנה שמסתיימת אחרונה עד שעת ההתחלה; שכנה הבאה = זו שמתחילה ראשונה מרגע הסיום.
 */
export function rankClinic(
  roomKey: RoomKey,
  sameDay: BlockingBooking[],
  start: Date,
  end: Date,
): ClinicRank {
  const mine = blockersOf(roomKey, sameDay);
  let prevEnd: number | null = null;
  let nextStart: number | null = null;
  let bookedMinutes = 0;
  for (const b of mine) {
    bookedMinutes += (b.endTime.getTime() - b.startTime.getTime()) / MINUTE;
    if (b.endTime <= start) prevEnd = Math.max(prevEnd ?? -Infinity, b.endTime.getTime());
    else if (b.startTime >= end) nextStart = Math.min(nextStart ?? Infinity, b.startTime.getTime());
  }
  const gapBefore = prevEnd === null ? null : (start.getTime() - prevEnd) / MINUTE;
  const gapAfter = nextStart === null ? null : (nextStart - end.getTime()) / MINUTE;
  const gaps = [gapBefore, gapAfter].filter((g): g is number => g !== null);
  const minGapMinutes = gaps.length ? Math.min(...gaps) : Infinity;

  let tier: ClinicRank["tier"];
  if (gapBefore === 0 && gapAfter === 0) tier = 1;
  else if (gapBefore === 0 || gapAfter === 0) tier = 2;
  else if (gaps.length) tier = 3;
  else tier = 4;
  return { roomKey, tier, minGapMinutes, bookedMinutes };
}

/** סדר העדיפויות: שכבה, פער קטן יותר, יותר שעות מוזמנות באותו יום, ולבסוף הסדר המספרי של הקליניקות */
export function compareRanks(a: ClinicRank, b: ClinicRank): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.minGapMinutes !== b.minGapMinutes) return a.minGapMinutes - b.minGapMinutes;
  if (a.bookedMinutes !== b.bookedMinutes) return b.bookedMinutes - a.bookedMinutes;
  return AUTO_PICK_ROOM_KEYS.indexOf(a.roomKey) - AUTO_PICK_ROOM_KEYS.indexOf(b.roomKey);
}

/**
 * הקליניקה הטובה ביותר מבין הפנויות, או null אם אין אף אחת.
 * `all` = כל ההזמנות החוסמות בסביבת הטווח (לבדיקת פנוי); `sameDay` = תת-קבוצה באותו יום (לדירוג).
 */
export function pickBestClinic(
  all: BlockingBooking[],
  sameDay: BlockingBooking[],
  start: Date,
  end: Date,
): ClinicRank | null {
  const free = AUTO_PICK_ROOM_KEYS.filter((k) => isClinicFree(k, all, start, end));
  if (free.length === 0) return null;
  return free.map((k) => rankClinic(k, sameDay, start, end)).sort(compareRanks)[0];
}
