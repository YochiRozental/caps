import { prisma } from "@/lib/prisma";
import type { Prisma, RoomKey } from "@/generated/prisma/client";
import { blockingAppointmentWhere, lockRoomZone } from "@/lib/booking";
import { CONFLICTING_ROOM_KEYS, ROOM_LOCK_ZONE } from "@/lib/rooms";
import { getRegularPricing, hourlyAgorotFor } from "@/lib/payments/pricing-db";
import { isWorkshopRoom } from "@/lib/payments/pricing";
import { lockAppointmentRow } from "@/lib/payments/shared";
import { chargeBasisAgorot, createPolicyDebt, durationMinutes, isAlreadyCovered, overrunFromAgreedAgorot } from "@/lib/finance/policy-debts";

export { createLateCancellationDebt, fullBookingPriceAgorot, isAutoPolicyDebtEnabled, overrunChargeAgorot } from "@/lib/finance/policy-debts";
export type { PolicyDebtKind } from "@/lib/finance/policy-debts";
import { cancelBooking, type CancelResult } from "@/lib/payments/booking-payment";
import type { PaymentProvider } from "@/lib/payments/provider";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError, requireReason } from "@/lib/finance/errors";

/**
 * חיובי מדיניות על הזמנות (ביטול מאוחר, אי הגעה, חריגה מזמן השכירות), ופעולות מנהל על הזמנה (ביטול ביוזמת הקפסולה,
 * העברה לחדר חלופי). עקרונות:
 *  - אין חיוב אוטומטי בכרטיס אשראי. "חיוב" = חוב (Debt) פתוח שמנהל מסדיר (תשלום חיצוני/ויתור) במנגנון החובות הקיים.
 *  - אין חיוב כפול: חוב מדיניות אחד לכל הזמנה ולכל סוג (אילוץ ייחודי במסד), וחוב ביטול/אי הגעה נוצר רק כשההזמנה
 *    עדיין אינה מכוסה (לא שולמה בכסף, לא נוצלו לה שעות, ואין לה חוב הזמנה שלא נמחל).
 *  - אין ניכוי כפול של שעות: הזמנה ששולמה מיתרה כבר "נוצלה" במלואה; אי הגעה/ביטול מאוחר אינם מנכים שוב.
 */

type Tx = Prisma.TransactionClient;

async function loadAppt(tx: Tx, appointmentId: string) {
  await lockAppointmentRow(tx, appointmentId);
  const appt = await tx.appointment.findUnique({ where: { id: appointmentId }, include: { room: true, shiftOccurrence: { select: { id: true } } } });
  if (!appt) throw new FinanceError("ההזמנה לא נמצאה", "NOT_FOUND");
  // הזמנה של משמרת (גם כזו שבוטלה ונותקה מהמפגש) מנוהלת רק במסך המשמרות: אין עליה חובות/העברות/ביטולי מדיניות
  if (appt.shiftOccurrence || appt.source === "SHIFT") throw new FinanceError("זוהי הזמנה של משמרת; הטיפול בה נעשה במסך המשמרות", "INVALID");
  return appt;
}

/** מה ייגבה באי הגעה (קריאה בלבד, להצגה למנהל לפני האישור): 0 אם ההזמנה כבר מכוסה, אחרת המחיר שסוכם בהזמנה */
export async function quoteNoShow(input: { appointmentId: string; verifiedPriceAgorot?: unknown }) {
  const appt = await prisma.appointment.findUnique({ where: { id: input.appointmentId }, include: { room: true } });
  if (!appt) throw new FinanceError("ההזמנה לא נמצאה", "NOT_FOUND");
  const covered = await prisma.$transaction((tx) => isAlreadyCovered(tx, appt));
  if (covered) return { appointmentId: appt.id, covered: true, amountAgorot: 0, priceSource: "COVERED" as const };
  const amount = chargeBasisAgorot(appt, input.verifiedPriceAgorot);
  return { appointmentId: appt.id, covered: false, amountAgorot: amount, priceSource: appt.agreedPriceAgorot != null ? ("SNAPSHOT" as const) : ("ADMIN_VERIFIED" as const) };
}

/**
 * תיעוד אי הגעה (מנהל בלבד, אחרי תחילת ההזמנה). ההזמנה נחשבת כמנוצלת במלואה: אם שולמה או נוצלו לה שעות — אין חיוב
 * ואין ניכוי נוסף; אם לא שולמה ואין לה חוב — נוצר חוב NO_SHOW במחיר שסוכם בהזמנה (כולל הנחה). הזמנה ישנה ללא מחיר
 * שמור מחייבת מחיר מאומת מהמנהל. החיוב נוצר רק באישור מפורש ובסכום שהוצג. אידמפוטנטי: תיעוד חוזר לא משנה דבר.
 */
export async function recordNoShow(input: { appointmentId: string; adminId: string; reason?: unknown; confirm?: unknown; expectedAmountAgorot?: unknown; verifiedPriceAgorot?: unknown; now?: Date }) {
  const now = input.now ?? new Date();
  const note = typeof input.reason === "string" ? input.reason.trim().slice(0, 300) : "";
  return prisma.$transaction(async (tx) => {
    const appt = await loadAppt(tx, input.appointmentId);
    if (appt.shiftOccurrence) throw new FinanceError("היעדרות ממפגש משמרת מתועדת במסך המשמרות", "INVALID");
    if (appt.status !== "CONFIRMED") throw new FinanceError("ניתן לתעד אי הגעה רק להזמנה מאושרת", "CONFLICT");
    if (appt.startTime.getTime() > now.getTime()) throw new FinanceError("לא ניתן לתעד אי הגעה לפני תחילת ההזמנה", "INVALID");
    if (appt.noShowAt) return { replayed: true, debtId: null as string | null, chargedAgorot: 0 };
    if (appt.overrunMinutes) throw new FinanceError("להזמנה זו כבר תועדה חריגה מזמן השכירות", "CONFLICT");

    const covered = await isAlreadyCovered(tx, appt);
    const amount = covered ? 0 : chargeBasisAgorot(appt, input.verifiedPriceAgorot);
    if (!covered) {
      if (input.confirm !== true) throw new FinanceError("יש לאשר במפורש את סכום החיוב", "INVALID", { amountAgorot: amount });
      if (input.expectedAmountAgorot !== amount) throw new FinanceError("סכום החיוב השתנה; יש להציג את הסכום מחדש ולאשר", "CONFLICT", { amountAgorot: amount });
    }
    await tx.appointment.update({ where: { id: appt.id }, data: { noShowAt: now, noShowById: input.adminId } });
    const debt = covered ? null : await createPolicyDebt(tx, { appt, kind: "NO_SHOW", amountAgorot: amount, actorId: input.adminId, reason: "no_show", linkAppointment: true });
    await writeAudit(tx, {
      action: "NO_SHOW_RECORDED",
      adminId: input.adminId,
      userId: appt.userId,
      entityType: "Appointment",
      entityId: appt.id,
      outcome: "ok",
      reason: note || "no_show",
      after: { covered, debtId: debt?.id ?? null, chargedAgorot: debt?.amountAgorot ?? 0, priceSource: covered ? "covered" : appt.agreedPriceAgorot != null ? "snapshot" : "admin_verified" },
    });
    return { replayed: false, debtId: debt?.id ?? null, chargedAgorot: debt?.amountAgorot ?? 0 };
  });
}

/** הצעת מחיר לחריגה (קריאה בלבד): יחסית לתעריף שסוכם בהזמנה (כולל הנחה). מוצגת למנהל לפני האישור */
export async function quoteOverrun(input: { appointmentId: string; minutes: unknown; verifiedPriceAgorot?: unknown }) {
  const minutes = typeof input.minutes === "number" ? input.minutes : NaN;
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 600) throw new FinanceError("מספר דקות החריגה חייב להיות שלם בין 1 ל-600", "INVALID");
  const appt = await prisma.appointment.findUnique({ where: { id: input.appointmentId }, include: { room: true } });
  if (!appt) throw new FinanceError("ההזמנה לא נמצאה", "NOT_FOUND");
  const basis = chargeBasisAgorot(appt, input.verifiedPriceAgorot);
  const bookingMinutes = durationMinutes(appt);
  return {
    appointmentId: appt.id,
    minutes,
    agreedPriceAgorot: basis,
    bookingMinutes,
    hourlyAgorot: Math.round((basis * 60) / bookingMinutes),
    priceSource: appt.agreedPriceAgorot != null ? ("SNAPSHOT" as const) : ("ADMIN_VERIFIED" as const),
    amountAgorot: overrunFromAgreedAgorot(minutes, basis, bookingMinutes),
  };
}

/**
 * תיעוד חריגה מזמן השכירות וחיוב יחסי. החיוב נוצר רק באישור מפורש של המנהל (confirm=true) ובסכום זהה לזה שהוצג לו
 * (expectedAmountAgorot), כדי שלא ייווצר סכום שהמנהל לא ראה. charge=false מתעד את החריגה בלי חיוב. פעם אחת להזמנה.
 */
export async function recordOverrun(input: { appointmentId: string; adminId: string; minutes: unknown; charge: unknown; confirm?: unknown; expectedAmountAgorot?: unknown; verifiedPriceAgorot?: unknown; reason: unknown; now?: Date }) {
  const reason = requireReason(input.reason);
  const now = input.now ?? new Date();
  const charge = input.charge === true;
  const minutes = typeof input.minutes === "number" ? input.minutes : NaN;
  if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 600) throw new FinanceError("מספר דקות החריגה חייב להיות שלם בין 1 ל-600", "INVALID");
  const quote = charge ? await quoteOverrun({ appointmentId: input.appointmentId, minutes, verifiedPriceAgorot: input.verifiedPriceAgorot }) : null;
  if (quote) {
    if (input.confirm !== true) throw new FinanceError("יש לאשר במפורש את סכום החיוב", "INVALID");
    if (input.expectedAmountAgorot !== quote.amountAgorot) throw new FinanceError("סכום החיוב השתנה; יש להציג את הסכום מחדש ולאשר", "CONFLICT", { amountAgorot: quote.amountAgorot });
  }
  return prisma.$transaction(async (tx) => {
    const appt = await loadAppt(tx, input.appointmentId);
    if (appt.status !== "CONFIRMED") throw new FinanceError("ניתן לתעד חריגה רק להזמנה מאושרת", "CONFLICT");
    if (appt.startTime.getTime() > now.getTime()) throw new FinanceError("לא ניתן לתעד חריגה לפני תחילת ההזמנה", "INVALID");
    if (appt.noShowAt) throw new FinanceError("להזמנה זו תועדה אי הגעה", "CONFLICT");
    if (appt.overrunMinutes) throw new FinanceError("לחריגה בהזמנה זו כבר קיים תיעוד", "CONFLICT");
    await tx.appointment.update({ where: { id: appt.id }, data: { overrunMinutes: minutes, overrunRecordedAt: now, overrunRecordedById: input.adminId } });
    const debt = quote
      ? await createPolicyDebt(tx, { appt, kind: "OVERRUN", amountAgorot: quote.amountAgorot, actorId: input.adminId, reason: `overrun_${minutes}m`, linkAppointment: false })
      : null;
    if (quote && !debt) throw new FinanceError("כבר קיים חיוב חריגה להזמנה זו", "CONFLICT");
    await writeAudit(tx, {
      action: "OVERRUN_RECORDED",
      adminId: input.adminId,
      userId: appt.userId,
      entityType: "Appointment",
      entityId: appt.id,
      outcome: "ok",
      reason,
      after: { minutes, hourlyAgorot: quote?.hourlyAgorot ?? null, chargedAgorot: debt?.amountAgorot ?? 0, debtId: debt?.id ?? null, priceSource: quote?.priceSource ?? null },
    });
    return { minutes, chargedAgorot: debt?.amountAgorot ?? 0, debtId: debt?.id ?? null };
  });
}

/**
 * חוב ביטול מאוחר שמנהל יוצר ידנית, להזמנה שבוטלה פחות מ-24 שעות לפני תחילתה ושלא נוצר לה חוב אוטומטי (מנגנון כבוי,
 * או הזמנה ישנה ללא מחיר שמור). דורש אישור מפורש ובסכום שהוצג; אין חיוב כפול.
 */
export async function createLateCancelDebtManually(input: { appointmentId: string; adminId: string; verifiedPriceAgorot?: unknown; confirm: unknown; expectedAmountAgorot: unknown; reason: unknown }) {
  const reason = requireReason(input.reason);
  return prisma.$transaction(async (tx) => {
    const appt = await loadAppt(tx, input.appointmentId);
    if (appt.status !== "CANCELLED") throw new FinanceError("ניתן ליצור חוב ביטול רק להזמנה שבוטלה", "CONFLICT");
    if (appt.cancelledByCapsule) throw new FinanceError("ההזמנה בוטלה ביוזמת הקפסולה; אין חיוב", "CONFLICT");
    if (await isAlreadyCovered(tx, appt)) throw new FinanceError("ההזמנה כבר מכוסה (שולמה, נוצלו שעות או קיים חוב)", "CONFLICT");
    const amount = chargeBasisAgorot(appt, input.verifiedPriceAgorot);
    if (input.confirm !== true) throw new FinanceError("יש לאשר במפורש את סכום החיוב", "INVALID", { amountAgorot: amount });
    if (input.expectedAmountAgorot !== amount) throw new FinanceError("סכום החיוב השתנה; יש להציג את הסכום מחדש ולאשר", "CONFLICT", { amountAgorot: amount });
    const debt = await createPolicyDebt(tx, { appt, kind: "LATE_CANCEL", amountAgorot: amount, actorId: input.adminId, reason: "late_cancellation_manual", linkAppointment: true });
    if (!debt) throw new FinanceError("כבר קיים חוב ביטול להזמנה זו", "CONFLICT");
    await writeAudit(tx, { action: "LATE_CANCEL_DEBT_CREATED_MANUAL", adminId: input.adminId, userId: appt.userId, entityType: "Debt", entityId: debt.id, outcome: "ok", reason, after: { appointmentId: appt.id, amountAgorot: amount, priceSource: appt.agreedPriceAgorot != null ? "snapshot" : "admin_verified" } });
    return { debtId: debt.id, amountAgorot: amount };
  });
}

/**
 * ביטול ביוזמת הקפסולה (תקלה/צורך תפעולי) כשאין חלופה מתאימה: החזר מלא או החזרת שעות, ללא קשר ל-24 שעות, ומחילת חוב
 * הזמנה. משתמש במסלול הביטול הקיים (cancelBooking עם חריג מנהל), כך שאין לוגיקת החזר כפולה. ההחזר הכספי דרך Make
 * אינו אוטומטי: הוא נשאר "ממתין" לטיפול ידני ב-Grow ולתיעוד (ראו manual-refunds).
 */
export async function cancelByCapsule(input: { appointmentId: string; adminId: string; provider: PaymentProvider; reason: unknown; now?: Date }): Promise<CancelResult> {
  const reason = requireReason(input.reason);
  const appt = await prisma.appointment.findUnique({ where: { id: input.appointmentId }, select: { id: true, userId: true, status: true } });
  if (!appt) throw new FinanceError("ההזמנה לא נמצאה", "NOT_FOUND");
  if (appt.status === "CANCELLED") throw new FinanceError("ההזמנה כבר בוטלה. לחריג החזר יש להשתמש בתור חריגי ההחזר", "CONFLICT");
  const result = await cancelBooking({ appointmentId: appt.id, requester: { id: input.adminId, role: "ADMIN" }, provider: input.provider, adminException: true, now: input.now });
  await prisma.$transaction(async (tx) => {
    await tx.appointment.update({ where: { id: appt.id }, data: { cancelledByCapsule: true, cancellationReason: reason, cancelledById: input.adminId } });
    await writeAudit(tx, { action: "BOOKING_CANCELLED_BY_CAPSULE", adminId: input.adminId, userId: appt.userId, entityType: "Appointment", entityId: appt.id, outcome: "ok", reason, after: { outcome: result.outcome, minutesRestored: result.minutesRestored, creditedMinutes: result.creditedMinutes, debtWaived: result.debtWaived } });
  });
  return result;
}

/**
 * העברת הזמנה לחדר חלופי (בתיאום עם הלקוח): אותו מועד, חדר פעיל באותה קטגוריית מחיר (אותו תעריף ואותו סוג יתרה —
 * רגיל/סדנאות), בדיקת זמינות ומניעת התנגשויות תחת נעילות האזור הקיימות. אין שינוי בתשלום או ביתרות.
 */
export async function transferAppointmentRoom(input: { appointmentId: string; adminId: string; toRoomKey: unknown; reason: unknown; now?: Date }) {
  const reason = requireReason(input.reason);
  const now = input.now ?? new Date();
  const toKey = input.toRoomKey as RoomKey;
  if (typeof input.toRoomKey !== "string" || !(toKey in CONFLICTING_ROOM_KEYS)) throw new FinanceError("חדר יעד לא תקין", "INVALID");
  const pricing = await getRegularPricing();
  const current = await prisma.appointment.findUnique({ where: { id: input.appointmentId }, include: { room: true } });
  if (!current) throw new FinanceError("ההזמנה לא נמצאה", "NOT_FOUND");
  const fromKey = current.room.key;
  if (fromKey === toKey) throw new FinanceError("ההזמנה כבר בחדר זה", "INVALID");
  if (hourlyAgorotFor(pricing, fromKey) !== hourlyAgorotFor(pricing, toKey) || isWorkshopRoom(fromKey) !== isWorkshopRoom(toKey)) {
    throw new FinanceError("ניתן להעביר רק לחדר באותה קטגוריית מחיר", "INVALID");
  }

  return prisma.$transaction(async (tx) => {
    // נעילת שני אזורי החדרים בסדר עולה (סדר עקבי מונע deadlock), לפני נעילת השורה
    for (const zone of [...new Set([ROOM_LOCK_ZONE[fromKey], ROOM_LOCK_ZONE[toKey]])].sort((a, b) => a - b)) {
      const key = (Object.keys(ROOM_LOCK_ZONE) as RoomKey[]).find((k) => ROOM_LOCK_ZONE[k] === zone)!;
      await lockRoomZone(tx, key);
    }
    const appt = await loadAppt(tx, current.id);
    if (appt.status !== "CONFIRMED") throw new FinanceError("ניתן להעביר רק הזמנה מאושרת", "CONFLICT");
    if (appt.shiftOccurrence) throw new FinanceError("שינוי חדר למפגש משמרת נעשה במסך המשמרות", "INVALID");
    if (appt.endTime.getTime() <= now.getTime()) throw new FinanceError("לא ניתן להעביר הזמנה שהסתיימה", "INVALID");
    const target = await tx.room.findUnique({ where: { key: toKey } });
    if (!target || !target.active) throw new FinanceError("חדר היעד אינו זמין", "INVALID");
    const conflicts = await tx.appointment.count({
      where: { ...blockingAppointmentWhere(now), id: { not: appt.id }, room: { key: { in: CONFLICTING_ROOM_KEYS[toKey] } }, startTime: { lt: appt.endTime }, endTime: { gt: appt.startTime } },
    });
    if (conflicts > 0) throw new FinanceError("חדר היעד תפוס במועד ההזמנה", "CONFLICT");
    await tx.appointment.update({ where: { id: appt.id }, data: { roomId: target.id } });
    await writeAudit(tx, { action: "BOOKING_ROOM_TRANSFERRED", adminId: input.adminId, userId: appt.userId, entityType: "Appointment", entityId: appt.id, outcome: "ok", reason, before: { roomKey: fromKey }, after: { roomKey: toKey } });
    return { appointmentId: appt.id, fromRoomKey: fromKey, toRoomKey: toKey };
  });
}
