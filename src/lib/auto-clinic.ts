import { prisma } from "@/lib/prisma";
import { jerusalemParts } from "@/lib/opening-hours";
import { assertBookable } from "@/lib/opening-hours-db";
import { blockingAppointmentWhere, OWN_HOLD_SOURCES, validateTimeRange } from "@/lib/booking";
import {
  AUTO_PICK_ROOM_KEYS,
  pickBestClinic,
  type BlockingBooking,
} from "@/lib/auto-clinic-rank";
import type { RoomKey } from "@/generated/prisma/client";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * בחירת קליניקה פנויה אוטומטית (קריאה בלבד: לא יוצרת הזמנה, החזקה או חיוב).
 * אותן בדיקות כמו יצירת הזמנה באתר: טווח זמן תקין, שבת/ימים סגורים, שעות פעילות ומסלול המשתמש (assertBookable),
 * ואותה שאילתת חסימה (blockingAppointmentWhere + CONFLICTING_ROOM_KEYS דרך auto-clinic-rank).
 * זורקת BookingError כשהטווח אינו תקין/אינו בשעות הפעילות; מחזירה null כשאין קליניקה פנויה.
 */
export async function findAutoClinic(params: {
  userId: string;
  startTime: Date;
  endTime: Date;
  now?: Date;
}): Promise<RoomKey | null> {
  const { userId, startTime, endTime, now = new Date() } = params;
  validateTimeRange(startTime, endTime, "WEB");
  await assertBookable(startTime, endTime, "WEB", userId);

  const rows = await prisma.appointment.findMany({
    where: {
      ...blockingAppointmentWhere(now),
      // קליניקות 1–4 וכן החדר המשולב, החוסם את 1 ו-2
      room: { key: { in: [...AUTO_PICK_ROOM_KEYS, "ROOM1_2"] } },
      startTime: { lt: new Date(endTime.getTime() + DAY_MS) },
      endTime: { gt: new Date(startTime.getTime() - DAY_MS) },
    },
    select: { startTime: true, endTime: true, userId: true, status: true, source: true, room: { select: { key: true } } },
  });
  // השמירה של המשתמש עצמו אינה חוסמת אותו. אם היא בדיוק למועד המבוקש, היא הבחירה: ממשיכים בה ולא פותחים אחרת
  const isOwnHold = (r: (typeof rows)[number]) =>
    r.userId === userId && r.status === "PENDING_PAYMENT" && OWN_HOLD_SOURCES.includes(r.source);
  const held = rows.find(
    (r) =>
      isOwnHold(r) &&
      AUTO_PICK_ROOM_KEYS.includes(r.room.key) &&
      r.startTime.getTime() === startTime.getTime() &&
      r.endTime.getTime() === endTime.getTime(),
  );
  if (held) return held.room.key;
  const all: BlockingBooking[] = rows.filter((r) => !isOwnHold(r)).map((r) => ({
    roomKey: r.room.key,
    startTime: r.startTime,
    endTime: r.endTime,
  }));

  // "אותו יום" לדירוג: לפי שעון ירושלים, כדי שהזמנות של הלילה הקודם/הבא לא ייחשבו שכנות
  const day = jerusalemParts(startTime).date;
  const sameDay = all.filter(
    (b) =>
      jerusalemParts(b.startTime).date === day ||
      jerusalemParts(new Date(b.endTime.getTime() - 1)).date === day,
  );
  const best = pickBestClinic(all, sameDay, startTime, endTime);
  return best ? best.roomKey : null;
}
