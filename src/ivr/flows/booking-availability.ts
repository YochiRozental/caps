import type { RoomKey } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { blockingAppointmentWhere, ownHoldWhere, validateTimeRange } from "@/lib/booking";
import { loadWindows, trackForUser } from "@/lib/opening-hours-db";
import { hoursRejection } from "@/lib/opening-hours";
import { shabbatViolation } from "@/lib/shabbat/rules";
import { jerusalemWallInstant } from "@/lib/jerusalem-time";
import { BookingError } from "@/lib/booking-error";
import { msg } from "@/lib/booking-messages";
import { CONFLICTING_ROOM_KEYS } from "@/lib/rooms";
import { ensureRooms } from "@/lib/rooms-db";
import { balanceMinutesFor, isWorkshopRoom } from "@/lib/payments/pricing";
import { loadUsableBalances } from "@/lib/payments/balances";
import type { Session } from "@/ivr/session";

export const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** מקש קבוע לכל קליניקה (כמו בעץ השלוחות); מושמעות רק הפנויות */
export const ROOM_KEYS_BY_DIGIT: [string, RoomKey][] = [["1", "ROOM1"], ["2", "ROOM2"], ["3", "ROOM3"], ["4", "ROOM4"], ["5", "ROOM1_2"], ["6", "WORKSHOP"]];

export async function balanceMinutes(s: Session) {
  const now = new Date();
  const sum = async (workshop: boolean) =>
    (await loadUsableBalances(prisma, s.userId, now, workshop)).reduce((n, b) => n + b.minutesRemaining, 0);
  return { regular: await sum(false), workshop: await sum(true) };
}

export interface SlotState {
  /** למה אי אפשר להזמין בשעה הזו כלל (עברה, מחוץ לפעילות, יום סגור). null = השעה עצמה מותרת */
  blocked: BookingError | null;
  /** קליניקות פנויות */
  free: RoomKey[];
  /** פנויות שהלקוח יכול להזמין (יש יתרה, או שמותר לשלם בכסף) */
  bookable: RoomKey[];
}

/**
 * תמונת מצב של טווח ימים, בטעינה אחת: חיפוש חלופות בודק מאות שעות ולכן לא פונה למסד לכל שעה.
 * הכללים הם אותן פונקציות של האתר (validateTimeRange, יום סגור, hoursRejection, הזמנות חוסמות); ההכרעה הסופית
 * נעשית שוב ביצירת ההחזקה (assertBookable ונעילה).
 */
export async function loadAvailability(s: Session, fromIso: string, days: number) {
  await ensureRooms();
  const from = jerusalemWallInstant(fromIso, 0);
  const [windows, track, rooms, balances, taken] = await Promise.all([
    loadWindows(),
    trackForUser(s.userId),
    prisma.room.findMany({ where: { active: true }, select: { key: true } }),
    s.payments.cashBooking ? null : balanceMinutes(s),
    prisma.appointment.findMany({
      // השמירה הזמנית של הלקוח עצמו אינה תופסת מקום עבורו
      where: { ...blockingAppointmentWhere(new Date()), NOT: ownHoldWhere(s.userId, new Date()), startTime: { lt: new Date(from.getTime() + (days + 1) * DAY) }, endTime: { gt: from } },
      select: { startTime: true, endTime: true, room: { select: { key: true } } },
    }),
  ]);
  const active = new Set(rooms.map((r) => r.key));

  return (start: Date): SlotState => {
    const end = new Date(start.getTime() + HOUR);
    try {
      validateTimeRange(start, end, "WEB");
    } catch (err) {
      if (err instanceof BookingError) return { blocked: err, free: [], bookable: [] };
      throw err;
    }
    const reason = shabbatViolation(start, end) ?? (track ? hoursRejection(windows, start, end, "IVR", track) : msg("ACCOUNT_SETUP_PENDING"));
    if (reason) return { blocked: new BookingError(reason), free: [], bookable: [] };
    const busy = new Set(taken.filter((a) => a.startTime < end && a.endTime > start).map((a) => a.room.key));
    const free = ROOM_KEYS_BY_DIGIT.map(([, key]) => key).filter((key) => active.has(key) && !CONFLICTING_ROOM_KEYS[key].some((other) => busy.has(other)));
    const bookable = free.filter((key) => !balances || balances[isWorkshopRoom(key) ? "workshop" : "regular"] >= balanceMinutesFor(key, 60));
    return { blocked: null, free, bookable };
  };
}
