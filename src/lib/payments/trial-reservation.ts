import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";

type Db = Pick<Prisma.TransactionClient, "user" | "appointment">;

/**
 * שחרור הנחת התנסות ששמורה להזמנה שההחזקה שלה פגה או שבוטלה, בלי להמתין ל-cron (expireStaleHolds). נקרא בפתיחת
 * תשלום חדש (הזמנה או כרטיסייה) ובתצוגת המחיר.
 *
 * בטוח כי הזמנה שהחזקתה פגה או שבוטלה לעולם אינה יכולה להיות מאושרת (finalizeBookingPayment מאשר רק החזקה בתוקף), ולכן
 * ההטבה אינה יכולה להיצרך דרכה; תשלום מאוחר עליה מוחזר. הזמנה מאושרת או החזקה בתוקף לא משתחררות. השחרור הוא
 * updateMany מותנה במזהה ההזמנה השמור, ולכן אינו דורס הטבה שנשמרה בינתיים להזמנה אחרת. בתוך טרנזקציה שנעלה את
 * שורת המשתמש (reserveTrialDiscount) הוא חלק מאותה נעילה.
 * מחזיר true אם שוחררה הטבה.
 */
export async function releaseStaleAppointmentReservation(userId: string, now: Date = new Date(), db: Db = prisma): Promise<boolean> {
  const user = await db.user.findUnique({ where: { id: userId }, select: { trialDiscountReservedAppointmentId: true } });
  const reservedId = user?.trialDiscountReservedAppointmentId;
  if (!reservedId) return false;
  const appt = await db.appointment.findUnique({ where: { id: reservedId }, select: { status: true, holdExpiresAt: true } });
  const stale =
    !appt ||
    appt.status === "CANCELLED" ||
    (appt.status === "PENDING_PAYMENT" && (!appt.holdExpiresAt || appt.holdExpiresAt.getTime() <= now.getTime()));
  if (!stale) return false;
  const { count } = await db.user.updateMany({ where: { id: userId, trialDiscountReservedAppointmentId: reservedId }, data: { trialDiscountReservedAppointmentId: null } });
  return count === 1;
}
