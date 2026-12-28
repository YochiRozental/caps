import { prisma } from "@/lib/prisma";
import { CONFLICTING_ROOM_KEYS, ROOM_LOCK_ZONE } from "@/lib/rooms";
import { ensureRooms } from "@/lib/rooms-db";
import { assertBookable } from "@/lib/opening-hours-db";
import {
  MIN_DURATION_MINUTES,
  MAX_DURATION_MINUTES,
} from "@/lib/business-rules";
import { BookingError } from "@/lib/booking-error";
import { isRetroactive } from "@/lib/retroactive";
import { msg } from "@/lib/booking-messages";
import { lockAppointmentRow } from "@/lib/payments/shared";
import { releaseAppointmentReservations } from "@/lib/payments/trial-reservation";
import { isAutoRefundEligible } from "@/lib/payments/policy";
import { getRegularPricing } from "@/lib/payments/pricing-db";
import { createLateCancellationDebt, fullBookingPriceAgorot } from "@/lib/finance/policy-debts";
import type { BookingSource, Prisma, RoomKey } from "@/generated/prisma/client";

export { BookingError } from "@/lib/booking-error";

/** שעון ירושלים נמצא תמיד בהפרש של מספר שעות שלם מ-UTC, כך שבדיקת הדקות/שניות ב-UTC שקולה לבדיקתן בשעון ירושלים */
function isOnTheHour(date: Date) {
  return (
    date.getUTCMinutes() === 0 &&
    date.getUTCSeconds() === 0 &&
    date.getUTCMilliseconds() === 0
  );
}

export function validateTimeRange(
  startTime: Date,
  endTime: Date,
  source: BookingSource,
  /** הזמנה רטרואקטיבית: נכבד רק עבור source ADMIN. מעביר אותו רק נתיב שאימת מנהל מול המסד */
  allowPast = false,
) {
  if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) {
    throw new BookingError(msg("INVALID_DATETIME"));
  }
  if (endTime <= startTime) {
    throw new BookingError(msg("END_BEFORE_START"));
  }
  // שעות עגולות בלבד נאכפות רק באתר הלקוחות (WEB): שם המשתמש בוחר שעת התחלה עגולה ומשך של 1 עד 4 שעות שלמות
  // (ר' isWebDuration בנתיבי /api/appointments ו-/api/payments/holds) — כך שעת הסיום עגולה ממילא.
  // ניהול, IVR ושעה חלופית למשמרת (source ADMIN/IVR) ממשיכים לתמוך בכל דקה ובכל משך, כפי שהיה.
  if (source === "WEB" && !isOnTheHour(startTime)) {
    throw new BookingError(msg("START_NOT_ON_HOUR"));
  }
  const durationMinutes = (endTime.getTime() - startTime.getTime()) / 60000;
  if (durationMinutes < MIN_DURATION_MINUTES) {
    throw new BookingError(msg("DURATION_TOO_SHORT", { min: MIN_DURATION_MINUTES }));
  }
  if (durationMinutes > MAX_DURATION_MINUTES) {
    throw new BookingError(msg("DURATION_TOO_LONG", { max: MAX_DURATION_MINUTES }));
  }
  if (startTime.getTime() < Date.now() && !(allowPast && source === "ADMIN")) {
    throw new BookingError(msg("PAST_TIME"));
  }
}

/** משך החזקת חדר עד השלמת תשלום */
export const HOLD_DURATION_MINUTES = 10;
/** תקרה להחזקות פעילות במקביל למשתמש אחד (מניעת חסימת חדרים בהחזקות סרק). חלה על החזקות מהטלפון; באתר יש שמירה אחת */
export const MAX_ACTIVE_HOLDS_PER_USER = 3;
/**
 * מקורות של "שמירה רגילה": החזקה שהלקוח פתח בעצמו. לכל לקוח לכל היותר אחת כזו, והיא חוסמת אחרים בלבד.
 * כרגע האתר בלבד: קו הטלפון (IVR) שומר את ההתנהגות הקודמת שלו עד להעלאה נפרדת של שינויי הטלפון.
 * החזקת מנהל (ADMIN) ומשמרת (SHIFT) אינן כאלה: הן ממשיכות לחסום ואינן משוחררות ע"י הלקוח.
 */
export const OWN_HOLD_SOURCES: readonly BookingSource[] = ["WEB"];

/** השמירה הרגילה הפעילה של המשתמש (שאילתה) */
export function ownHoldWhere(userId: string, now: Date): Prisma.AppointmentWhereInput {
  return { userId, status: "PENDING_PAYMENT", source: { in: [...OWN_HOLD_SOURCES] }, holdExpiresAt: { gt: now } };
}

/** תשלום שמונע שחרור של שמירה: נפתח ב-Grow (ייתכן שישולם), או הצליח וטרם יושם */
const openPaymentWhere = { purpose: "BOOKING", status: { in: ["PENDING", "SUCCEEDED"] } } satisfies Prisma.PaymentWhereInput;

export function isSameSlot(
  hold: { startTime: Date; endTime: Date; room: { key: RoomKey } },
  slot: { roomKey: RoomKey; startTime: Date; endTime: Date },
): boolean {
  return (
    hold.room.key === slot.roomKey &&
    hold.startTime.getTime() === slot.startTime.getTime() &&
    hold.endTime.getTime() === slot.endTime.getTime()
  );
}

/** השמירה הפעילה של המשתמש ומצב התשלום שלה, לתצוגה ולשאלה בטלפון. קריאה בלבד; ההכרעה נעשית שוב תחת נעילה */
export async function findOwnHold(userId: string, now: Date = new Date()) {
  const hold = await prisma.appointment.findFirst({
    where: ownHoldWhere(userId, now),
    orderBy: { createdAt: "desc" },
    include: { room: true, payments: { where: openPaymentWhere, select: { id: true } } },
  });
  return hold && { ...hold, paymentOpen: hold.payments.length > 0 };
}

/**
 * הזמנה שחוסמת חדר: מאושרת, או החזקה שעדיין לא פגה. החזקה שפגה אינה חוסמת גם אם הניקוי טרם רץ —
 * התנאי נבדק מול הזמן עצמו ולא מול הסטטוס בלבד. כל שאילתת זמינות/התנגשות חייבת להשתמש בו.
 */
export function blockingAppointmentWhere(
  now: Date,
): Prisma.AppointmentWhereInput {
  return {
    OR: [
      { status: "CONFIRMED" },
      { status: "PENDING_PAYMENT", holdExpiresAt: { gt: now } },
    ],
  };
}

export async function findConflictingAppointments(
  roomKey: RoomKey,
  startTime: Date,
  endTime: Date,
  excludeAppointmentId?: string,
) {
  const conflictingKeys = CONFLICTING_ROOM_KEYS[roomKey];
  return prisma.appointment.findMany({
    where: {
      ...blockingAppointmentWhere(new Date()),
      id: excludeAppointmentId ? { not: excludeAppointmentId } : undefined,
      room: { key: { in: conflictingKeys } },
      startTime: { lt: endTime },
      endTime: { gt: startTime },
    },
    include: { room: true, user: true },
  });
}

/** מרחב השמות של נעילות ה-advisory של יצירת הזמנות (הנעילה היא לפי זוג מספרים: מרחב, אזור) */
const APPOINTMENT_LOCK_NAMESPACE = 7301;
/** נעילה לפי משתמש: מסדרת בטור בקשות מקבילות של אותו לקוח, כדי שלא יהיו לו שתי שמירות */
const USER_HOLD_LOCK_NAMESPACE = 7302;

/**
 * נועל את כל מה שהזמנה חדשה של לקוח נוגעת בו, ומחזיר את שמירותיו הפעילות. סדר הנעילות: משתמש, אזורי החדרים (בסדר עולה),
 * שורות ההזמנה. האזור והשורה של השמירה הקודמת ננעלים כדי שאישור או פתיחת תשלום שלה לא יתרחשו תוך כדי שחרורה.
 */
async function lockOwnHolds(tx: Prisma.TransactionClient, userId: string, roomKey: RoomKey, now: Date) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${USER_HOLD_LOCK_NAMESPACE}::int, hashtext(${userId}::text))`;
  const query = { where: ownHoldWhere(userId, now), include: { room: true, user: { select: { id: true, name: true } } } };
  const before = await tx.appointment.findMany(query);
  const zones = [...new Set([roomKey, ...before.map((h) => h.room.key)].map((key) => ROOM_LOCK_ZONE[key]))].sort((a, b) => a - b);
  for (const zone of zones) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${APPOINTMENT_LOCK_NAMESPACE}::int, ${zone}::int)`;
  }
  if (before.length === 0) return before;
  for (const id of before.map((h) => h.id).sort()) await lockAppointmentRow(tx, id);
  return tx.appointment.findMany(query);
}

/** ההזמנות שחוסמות את המועד, בלי השמירות של הלקוח עצמו (הן מוחלפות) */
function findConflictsExcept(
  tx: Prisma.TransactionClient,
  slot: { roomKey: RoomKey; startTime: Date; endTime: Date },
  now: Date,
  excludeIds: string[],
) {
  return tx.appointment.findMany({
    where: {
      ...blockingAppointmentWhere(now),
      id: { notIn: excludeIds },
      room: { key: { in: CONFLICTING_ROOM_KEYS[slot.roomKey] } },
      startTime: { lt: slot.endTime },
      endTime: { gt: slot.startTime },
    },
  });
}

/** משחרר שמירות קודמות, באותה טרנזקציה שמבטיחה את המועד החדש. שמירה עם תשלום פתוח לא משוחררת: רק בביטול מפורש */
async function releaseOwnHolds(tx: Prisma.TransactionClient, userId: string, ids: string[]) {
  if (ids.length === 0) return;
  if ((await tx.payment.count({ where: { appointmentId: { in: ids }, ...openPaymentWhere } })) > 0) {
    throw new BookingError(msg("HOLD_PAYMENT_OPEN"));
  }
  await tx.appointment.updateMany({
    where: { id: { in: ids }, status: "PENDING_PAYMENT" },
    data: { status: "CANCELLED", holdExpiresAt: null },
  });
  await releaseAppointmentReservations(userId, ids, tx);
}


/**
 * תמונת מצב של המחיר שסוכם בעת יצירת ההזמנה (מחירון נוכחי של החדר, לפי דקה; ההנחה, אם תינתן, נרשמת באישור התשלום).
 * חיובי מדיניות עתידיים (ביטול מאוחר/אי הגעה/חריגה) נשענים עליה, כך ששינוי מחירון לא משפיע על הזמנה קיימת.
 * אם המחירון אינו זמין — נשאר null (אין ניחוש; מנהל יזין מחיר מאומת בעת הצורך).
 */
async function agreedPriceSnapshot(roomKey: RoomKey, startTime: Date, endTime: Date) {
  try {
    const price = fullBookingPriceAgorot({ startTime, endTime, room: { key: roomKey } }, await getRegularPricing());
    return { agreedListPriceAgorot: price, agreedDiscountAgorot: 0, agreedPriceAgorot: price };
  } catch {
    return {};
  }
}

export async function createAppointment(params: {
  userId: string;
  roomKey: RoomKey;
  startTime: Date;
  endTime: Date;
  notes?: string;
  source?: BookingSource;
}) {
  const { userId, roomKey, startTime, endTime, notes, source = "WEB" } = params;

  validateTimeRange(startTime, endTime, source);
  // שבת סגורה לכולם (כולל מנהל) ושעות הפעילות נאכפות — לפני כל גישה למסד
  await assertBookable(startTime, endTime, source, userId);

  await ensureRooms();
  const room = await prisma.room.findUnique({ where: { key: roomKey } });
  if (!room || !room.active) {
    throw new BookingError(msg("ROOM_UNAVAILABLE"));
  }

  const snapshot = await agreedPriceSnapshot(roomKey, startTime, endTime);
  return prisma.$transaction(async (tx) => {
    // בלי נעילה שתי בקשות מקבילות יעברו שתיהן את בדיקת החפיפה. הנעילה משתחררת אוטומטית בסיום הטרנזקציה
    const now = new Date();
    let own: string[] = [];
    if (OWN_HOLD_SOURCES.includes(source)) {
      own = (await lockOwnHolds(tx, userId, roomKey, now)).map((h) => h.id);
    } else {
      await lockRoomZone(tx, roomKey);
    }
    if ((await findConflictsExcept(tx, { roomKey, startTime, endTime }, now, own)).length > 0) {
      throw new BookingError(msg("ROOM_TAKEN"));
    }
    await releaseOwnHolds(tx, userId, own);

    return tx.appointment.create({
      data: {
        userId,
        roomId: room.id,
        startTime,
        endTime,
        notes,
        source,
        ...snapshot,
      },
      // התגובה מוחזרת ללקוח — רק שדות לא רגישים (לעולם לא passwordHash, ת"ז, פרטי כרטיס)
      include: { room: true, user: { select: { id: true, name: true } } },
    });
  });
}

export async function cancelAppointment(
  appointmentId: string,
  requestingUser: { id: string; role: string },
) {
  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
  });
  if (!appointment) {
    throw new BookingError("ההזמנה לא נמצאה");
  }
  if (
    requestingUser.role !== "ADMIN" &&
    appointment.userId !== requestingUser.id
  ) {
    throw new BookingError("אין הרשאה לבטל הזמנה זו");
  }
  // מופע של משמרת קבועה: שינוי וביטול מחייבים אישור מנהל במסלול המשמרות (כולל ההשפעה על החיוב), לא ביטול הזמנה בודדת
  if ((await prisma.shiftOccurrence.count({ where: { appointmentId } })) > 0) {
    throw new BookingError(
      "זהו מופע של משמרת קבועה. שינוי או ביטול מחייבים בקשה ואישור מנהל במסך המשמרות",
    );
  }
  // הזמנה ששולמה מקוונת (בכסף או מיתרת דקות) מבוטלת רק דרך מסלול הביטול עם החזר (payments/booking-payment), כדי שלא יאבדו כסף או דקות
  const paid = await prisma.payment.count({
    where: { appointmentId, status: "SUCCEEDED" },
  });
  if (paid > 0 || appointment.paidFromBalanceMinutes > 0) {
    throw new BookingError("הזמנה ששולמה מבוטלת דרך מסלול הביטול עם החזר");
  }
  // מדיניות הביטול חלה גם על הזמנה שלא שולמה: ביטול מאושרת פחות מ-24 שעות לפני תחילתה יוצר חוב במחיר המלא (פעם אחת)
  const now = new Date();
  // ביטול ע"י מנהל של הזמנה שנקלטה בדיעבד הוא תיקון רישום, לא ביטול מאוחר של לקוח
  const correction = requestingUser.role === "ADMIN" && isRetroactive(appointment);
  const late = appointment.status === "CONFIRMED" && !correction && !isAutoRefundEligible({ startTime: appointment.startTime, now });

  return prisma.$transaction(async (tx) => {
    const { count } = await tx.appointment.updateMany({
      where: { id: appointmentId, status: { not: "CANCELLED" } },
      data: { status: "CANCELLED" },
    });
    if (count === 1 && late) {
      const room = await tx.room.findUniqueOrThrow({ where: { id: appointment.roomId }, select: { key: true } });
      await createLateCancellationDebt(tx, { appt: { ...appointment, room }, actorId: requestingUser.id });
    }
    return tx.appointment.findUniqueOrThrow({ where: { id: appointmentId } });
  });
}

/** נעילת ה-advisory של אזור החדר. תמיד הנעילה הראשונה בטרנזקציה, לפני נעילת שורות (סדר עקבי מונע deadlock) */
export async function lockRoomZone(
  tx: Pick<Prisma.TransactionClient, "$executeRaw">,
  roomKey: RoomKey,
) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${APPOINTMENT_LOCK_NAMESPACE}::int, ${ROOM_LOCK_ZONE[roomKey]}::int)`;
}

/**
 * יוצר החזקה זמנית (PENDING_PAYMENT) של חדר ל-HOLD_DURATION_MINUTES. אותן בדיקות ואותה נעילה כמו createAppointment.
 * אידמפוטנטי: אם למשתמש כבר יש החזקה פעילה על אותו חדר ואותו טווח (רענון דף, לחיצה כפולה, חזרה למועד) היא מוחזרת
 * כמות שהיא עם resumed=true. מועד אחר מחליף את השמירה הקודמת (ראו OWN_HOLD_SOURCES), אלא אם יש לה תשלום פתוח.
 */
export async function createBookingHold(params: {
  userId: string;
  roomKey: RoomKey;
  startTime: Date;
  endTime: Date;
  notes?: string;
  source?: BookingSource;
  now?: Date;
  /** ראו validateTimeRange */
  allowPast?: boolean;
}) {
  const {
    userId,
    roomKey,
    startTime,
    endTime,
    notes,
    source = "WEB",
    now = new Date(),
    allowPast = false,
  } = params;

  validateTimeRange(startTime, endTime, source, allowPast);
  await assertBookable(startTime, endTime, source, userId);

  await ensureRooms();
  const room = await prisma.room.findUnique({ where: { key: roomKey } });
  if (!room || !room.active) {
    throw new BookingError(msg("ROOM_UNAVAILABLE"));
  }

  const snapshot = await agreedPriceSnapshot(roomKey, startTime, endTime);
  return prisma.$transaction(async (tx) => {
    const slot = { roomKey, startTime, endTime };
    const create = async () => ({
      ...(await tx.appointment.create({
        data: {
          userId,
          roomId: room.id,
          startTime,
          endTime,
          notes,
          source,
          status: "PENDING_PAYMENT",
          paymentStatus: "UNPAID",
          holdExpiresAt: new Date(now.getTime() + HOLD_DURATION_MINUTES * 60_000),
          ...snapshot,
        },
        include: { room: true, user: { select: { id: true, name: true } } },
      })),
      resumed: false,
    });

    if (OWN_HOLD_SOURCES.includes(source)) {
      const own = await lockOwnHolds(tx, userId, roomKey, now);
      // אותו מועד שכבר שמור ללקוח: ממשיכים בו, בלי הזמנה נוספת ובלי לאפס את הזמן
      const same = own.find((h) => isSameSlot(h, slot));
      if (same) return { ...same, resumed: true };
      const ids = own.map((h) => h.id);
      // קודם מבטיחים שהמועד החדש פנוי, ורק אז משחררים: כישלון משאיר את השמירה הקודמת כפי שהיא
      if ((await findConflictsExcept(tx, slot, now, ids)).length > 0) throw new BookingError(msg("ROOM_TAKEN"));
      await releaseOwnHolds(tx, userId, ids);
      return create();
    }

    // החזקת מנהל או טלפון: כמו קודם. אותה בקשה חוזרת מחזירה את אותה החזקה; כל חפיפה אחרת היא התנגשות
    await lockRoomZone(tx, roomKey);
    const conflicts = await tx.appointment.findMany({
      where: {
        ...blockingAppointmentWhere(now),
        room: { key: { in: CONFLICTING_ROOM_KEYS[roomKey] } },
        startTime: { lt: endTime },
        endTime: { gt: startTime },
      },
      include: { room: true, user: { select: { id: true, name: true } } },
    });
    if (conflicts.length > 0) {
      const existing = conflicts[0];
      const isSameRequest =
        conflicts.length === 1 &&
        existing.status === "PENDING_PAYMENT" &&
        existing.userId === userId &&
        existing.source === source &&
        isSameSlot(existing, slot);
      if (isSameRequest) return { ...existing, resumed: true };
      throw new BookingError(msg("ROOM_TAKEN"));
    }

    if (source !== "ADMIN") {
      const active = await tx.appointment.count({
        where: {
          userId,
          status: "PENDING_PAYMENT",
          // החזקות של משמרת ממתינה לתשלום (12 מפגשים) אינן נספרות במכסת ההחזקות להזמנות בודדות
          source: { not: "SHIFT" },
          holdExpiresAt: { gt: now },
        },
      });
      if (active >= MAX_ACTIVE_HOLDS_PER_USER) {
        throw new BookingError(msg("HOLD_LIMIT", { max: MAX_ACTIVE_HOLDS_PER_USER, minutes: HOLD_DURATION_MINUTES }));
      }
    }
    return create();
  });
}
