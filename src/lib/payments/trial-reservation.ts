import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * שמירה, ניצול ושחרור של הטבות חד-פעמיות. שני סוגים, באותה תבנית (usedAt + שמירה להזמנה או לרכישה):
 * - הטבת ההיכרות, משותפת לכל מבצעי ההיכרות: עמודות trialDiscount* ב-User.
 * - מימוש חד-פעמי של מבצע מסוים: שורה ב-PromotionRedemption.
 */

type Db = Pick<Prisma.TransactionClient, "user" | "appointment" | "promotionRedemption">;

export interface BenefitSlot {
  usedAt: Date | null;
  reservedAppointmentId: string | null;
  reservedPaymentId: string | null;
}

/** מצב ההטבות של לקוח: ההיכרות, והמבצעים החד-פעמיים לפי מזהה. null = אין לקוח */
export async function loadBenefits(userId: string, db: Db = prisma): Promise<{ intro: BenefitSlot; promotions: Map<string, BenefitSlot> } | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { trialDiscountUsedAt: true, trialDiscountReservedAppointmentId: true, trialDiscountReservedPaymentId: true },
  });
  if (!user) return null;
  const rows = await db.promotionRedemption.findMany({ where: { userId } });
  return {
    intro: { usedAt: user.trialDiscountUsedAt, reservedAppointmentId: user.trialDiscountReservedAppointmentId, reservedPaymentId: user.trialDiscountReservedPaymentId },
    promotions: new Map(rows.map((r) => [r.promotionId, r])),
  };
}

/** פנויה להזמנה: לא נוצלה, ואינה שמורה לרכישה או להזמנה אחרת. undefined = מעולם לא נשמרה */
export const freeForBooking = (s: BenefitSlot | undefined, appointmentId: string) =>
  !s || (!s.usedAt && !s.reservedPaymentId && (!s.reservedAppointmentId || s.reservedAppointmentId === appointmentId));

/** פנויה לרכישת כרטיסייה */
export const freeForPurchase = (s: BenefitSlot | undefined, paymentId?: string) =>
  !s || (!s.usedAt && !s.reservedAppointmentId && (!s.reservedPaymentId || s.reservedPaymentId === paymentId));

/** שמירת מבצע חד-פעמי להזמנה או לרכישה. הקורא נועל את שורת המשתמש ובדק שהמבצע פנוי */
export async function reservePromotion(db: Db, userId: string, promotionId: string, target: { reservedAppointmentId: string } | { reservedPaymentId: string }) {
  await db.promotionRedemption.upsert({ where: { userId_promotionId: { userId, promotionId } }, create: { userId, promotionId, ...target }, update: target });
}

/** ניצול סופי של מבצע חד-פעמי. לעולם לא מתאפס */
export async function markPromotionUsed(db: Db, userId: string, promotionId: string, now: Date = new Date()) {
  await db.promotionRedemption.upsert({ where: { userId_promotionId: { userId, promotionId } }, create: { userId, promotionId, usedAt: now }, update: {} });
  await db.promotionRedemption.updateMany({ where: { userId, promotionId, usedAt: null }, data: { usedAt: now } });
  await db.promotionRedemption.updateMany({ where: { userId, promotionId }, data: { reservedAppointmentId: null, reservedPaymentId: null } });
}

/** משחרר את כל ההטבות ששמורות להזמנות האלה (שלא יסתיימו באישור) */
export async function releaseAppointmentReservations(userId: string, appointmentIds: string[], db: Db = prisma) {
  await db.user.updateMany({ where: { id: userId, trialDiscountReservedAppointmentId: { in: appointmentIds } }, data: { trialDiscountReservedAppointmentId: null } });
  await db.promotionRedemption.updateMany({ where: { userId, reservedAppointmentId: { in: appointmentIds } }, data: { reservedAppointmentId: null } });
}

/** משחרר את כל ההטבות ששמורות לרכישת כרטיסייה */
export async function releasePaymentReservations(paymentId: string, db: Db = prisma) {
  await db.user.updateMany({ where: { trialDiscountReservedPaymentId: paymentId }, data: { trialDiscountReservedPaymentId: null } });
  await db.promotionRedemption.updateMany({ where: { reservedPaymentId: paymentId }, data: { reservedPaymentId: null } });
}

/**
 * שחרור הטבות ששמורות להזמנה שההחזקה שלה פגה או שבוטלה, בלי להמתין ל-cron (expireStaleHolds). נקרא בפתיחת
 * תשלום חדש (הזמנה או כרטיסייה) ובתצוגת המחיר.
 *
 * בטוח כי הזמנה שהחזקתה פגה או שבוטלה לעולם אינה יכולה להיות מאושרת (finalizeBookingPayment מאשר רק החזקה בתוקף), ולכן
 * ההטבה אינה יכולה להיצרך דרכה; תשלום מאוחר עליה מוחזר. הזמנה מאושרת או החזקה בתוקף לא משתחררות. השחרור מותנה
 * במזהה ההזמנה השמור, ולכן אינו דורס הטבה שנשמרה בינתיים להזמנה אחרת. בתוך טרנזקציה שנעלה את שורת המשתמש
 * (reserveDiscount) הוא חלק מאותה נעילה. מחזיר true אם שוחררה הטבה.
 */
export async function releaseStaleAppointmentReservation(userId: string, now: Date = new Date(), db: Db = prisma): Promise<boolean> {
  const benefits = await loadBenefits(userId, db);
  if (!benefits) return false;
  const reserved = [...new Set([benefits.intro, ...benefits.promotions.values()].flatMap((s) => s.reservedAppointmentId ?? []))];
  const stale: string[] = [];
  for (const id of reserved) {
    const appt = await db.appointment.findUnique({ where: { id }, select: { status: true, holdExpiresAt: true } });
    if (!appt || appt.status === "CANCELLED" || (appt.status === "PENDING_PAYMENT" && (!appt.holdExpiresAt || appt.holdExpiresAt.getTime() <= now.getTime()))) stale.push(id);
  }
  if (stale.length === 0) return false;
  await releaseAppointmentReservations(userId, stale, db);
  return true;
}
