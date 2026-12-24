import { prisma } from "@/lib/prisma";
import { cancelBooking } from "@/lib/payments/booking-payment";
import { cancelShiftPurchase } from "@/lib/shifts/purchase";
import { errorKind } from "@/ivr/errors";
import type { Session } from "@/ivr/session";

/** החזקה משתחררת. לעולם לא נוגעים בהזמנה שכבר אושרה */
export async function releaseHold(s: Session, appointmentId: string) {
  if (!s.payments.provider) return;
  try {
    const row = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { status: true } });
    if (row?.status !== "PENDING_PAYMENT") return;
    // תשלום אמיתי פתוח (נפתח באתר): לא משחררים. מנגנון התשלומים והשחזור מטפל בו. תשלומי בדיקה של הקו כן מבוטלים
    const paying = await prisma.payment.count({
      where: { appointmentId, purpose: "BOOKING", status: { in: ["PENDING", "SUCCEEDED"] }, ...(s.payments.sim && { provider: { not: s.payments.sim.name } }) },
    });
    if (paying > 0) return;
    await cancelBooking({ appointmentId, requester: { id: s.userId, role: "CLIENT" }, provider: s.payments.provider });
  } catch (err) {
    console.error(`[ivr] hold release failed: ${errorKind(err)}`);
  }
}

/** רק רכישות שנפתחו בקו: רכישה שנפתחה באתר נשארת, והלקוח מחליט לגביה בשלוחה 5 */
const openedOnLine = { idempotencyKey: { contains: ":ivr-" } };

/** שאריות משיחה שנקטעה בתקלה: החזקות של הקו ורכישות בדיקה שלא הסתיימו (אפיון §3.4) */
export async function releaseLeftovers(s: Session) {
  const holds = await prisma.appointment.findMany({
    where: { userId: s.userId, source: "IVR", status: "PENDING_PAYMENT" },
    select: { id: true },
  });
  for (const hold of holds) await releaseHold(s, hold.id);

  const sim = s.payments.sim;
  if (!sim) return;
  const shifts = await prisma.shift.findMany({ where: { userId: s.userId, status: "PENDING", purchasePayment: { provider: sim.name, status: "PENDING", ...openedOnLine } }, select: { id: true } });
  for (const shift of shifts) {
    try {
      await cancelShiftPurchase({ userId: s.userId, shiftId: shift.id, provider: sim });
    } catch (err) {
      console.error(`[ivr] session purchase cleanup failed: ${errorKind(err)}`);
    }
  }
  const pending = await prisma.payment.findMany({ where: { userId: s.userId, provider: sim.name, status: "PENDING", purpose: "PACKAGE", ...openedOnLine } });
  for (const payment of pending) {
    try {
      if (payment.providerPaymentId) await sim.cancelPayment(payment.providerPaymentId);
      await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING" }, data: { status: "CANCELLED" } });
      await prisma.user.updateMany({ where: { id: s.userId, trialDiscountReservedPaymentId: payment.id }, data: { trialDiscountReservedPaymentId: null } });
    } catch (err) {
      console.error(`[ivr] purchase cleanup failed: ${errorKind(err)}`);
    }
  }
}
