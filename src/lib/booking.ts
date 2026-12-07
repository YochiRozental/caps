import { prisma } from "@/lib/prisma";
import { CONFLICTING_ROOM_KEYS, ROOM_LOCK_ZONE } from "@/lib/rooms";
import { ensureRooms } from "@/lib/rooms-db";
import { assertBookable } from "@/lib/opening-hours-db";
import {
  MIN_DURATION_MINUTES,
  MAX_DURATION_MINUTES,
} from "@/lib/business-rules";
import { BookingError } from "@/lib/booking-error";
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
) {
  if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) {
    throw new BookingError("תאריך/שעה לא תקינים");
  }
  if (endTime <= startTime) {
    throw new BookingError("שעת הסיום חייבת להיות אחרי שעת ההתחלה");
  }
  // שעות עגולות בלבד נאכפות רק באתר הלקוחות (WEB): שם המשתמש בוחר שעת התחלה בלבד, תמיד לשעה אחת עגולה (ר' /api/appointments
  // ו-/api/payments/holds, שמוודאים כבר היום משך של בדיוק WEB_BOOKING_DURATION_MINUTES — כך שעת הסיום עגולה ממילא).
  // ניהול, IVR ושעה חלופית למשמרת (source ADMIN/IVR) ממשיכים לתמוך בכל דקה ובכל משך, כפי שהיה.
  if (source === "WEB" && !isOnTheHour(startTime)) {
    throw new BookingError("שעת ההתחלה חייבת להיות שעה עגולה (בלי דקות)");
  }
  const durationMinutes = (endTime.getTime() - startTime.getTime()) / 60000;
  if (durationMinutes < MIN_DURATION_MINUTES) {
    throw new BookingError(
      `משך ההזמנה המינימלי הוא ${MIN_DURATION_MINUTES} דקות`,
    );
  }
  if (durationMinutes > MAX_DURATION_MINUTES) {
    throw new BookingError(
      `משך ההזמנה המקסימלי הוא ${MAX_DURATION_MINUTES} דקות`,
    );
  }
  if (startTime.getTime() < Date.now()) {
    throw new BookingError("לא ניתן לקבוע הזמנה בזמן שכבר עבר");
  }
}

/** משך החזקת חדר עד השלמת תשלום */
export const HOLD_DURATION_MINUTES = 10;
/** תקרה להחזקות פעילות במקביל למשתמש אחד (מניעת חסימת חדרים בהחזקות סרק). לא חל על מנהל */
export const MAX_ACTIVE_HOLDS_PER_USER = 3;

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
    throw new BookingError("החדר המבוקש אינו זמין");
  }

  const snapshot = await agreedPriceSnapshot(roomKey, startTime, endTime);
  return prisma.$transaction(async (tx) => {
    // בלי נעילה שתי בקשות מקבילות יעברו שתיהן את בדיקת החפיפה. הנעילה משתחררת אוטומטית בסיום הטרנזקציה
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${APPOINTMENT_LOCK_NAMESPACE}::int, ${ROOM_LOCK_ZONE[roomKey]}::int)`;
    const conflictingKeys = CONFLICTING_ROOM_KEYS[roomKey];
    const conflicts = await tx.appointment.findMany({
      where: {
        ...blockingAppointmentWhere(new Date()),
        room: { key: { in: conflictingKeys } },
        startTime: { lt: endTime },
        endTime: { gt: startTime },
      },
    });

    if (conflicts.length > 0) {
      throw new BookingError("החדר תפוס בטווח הזמן שנבחר, אנא בחר שעה אחרת");
    }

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
  const late = appointment.status === "CONFIRMED" && !isAutoRefundEligible({ startTime: appointment.startTime, now });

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
 * אידמפוטנטי: אם למשתמש כבר יש החזקה פעילה על אותו חדר ואותו טווח (רענון דף, לחיצה כפולה) היא מוחזרת כמות שהיא.
 */
export async function createBookingHold(params: {
  userId: string;
  roomKey: RoomKey;
  startTime: Date;
  endTime: Date;
  notes?: string;
  source?: BookingSource;
  now?: Date;
}) {
  const {
    userId,
    roomKey,
    startTime,
    endTime,
    notes,
    source = "WEB",
    now = new Date(),
  } = params;

  validateTimeRange(startTime, endTime, source);
  await assertBookable(startTime, endTime, source, userId);

  await ensureRooms();
  const room = await prisma.room.findUnique({ where: { key: roomKey } });
  if (!room || !room.active) {
    throw new BookingError("החדר המבוקש אינו זמין");
  }

  const snapshot = await agreedPriceSnapshot(roomKey, startTime, endTime);
  return prisma.$transaction(async (tx) => {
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
      const isMyHold =
        conflicts.length === 1 &&
        existing.status === "PENDING_PAYMENT" &&
        existing.userId === userId &&
        // החזקה של מקור אחר (למשל החזקת לקוח מול הזמנת מנהל עבורו) היא התנגשות, לא "אותה בקשה חוזרת"
        existing.source === source &&
        existing.roomId === room.id &&
        existing.startTime.getTime() === startTime.getTime() &&
        existing.endTime.getTime() === endTime.getTime();
      if (isMyHold) return existing;
      throw new BookingError("החדר תפוס בטווח הזמן שנבחר, אנא בחר שעה אחרת");
    }

    if (source !== "ADMIN") {
      const active = await tx.appointment.count({
        where: {
          userId,
          status: "PENDING_PAYMENT",
          // החזקות של ססיה ממתינה לתשלום (12 מפגשים) אינן נספרות במכסת ההחזקות להזמנות בודדות
          source: { not: "SHIFT" },
          holdExpiresAt: { gt: now },
        },
      });
      if (active >= MAX_ACTIVE_HOLDS_PER_USER) {
        throw new BookingError(
          "יש לך כבר מספר החזקות פעילות; השלם תשלום או המתן לפקיעתן",
        );
      }
    }

    return tx.appointment.create({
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
    });
  });
}
