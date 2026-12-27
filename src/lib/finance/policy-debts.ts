import type { Prisma, RoomKey } from "@/generated/prisma/client";
import { hourlyAgorotFor, type RegularPricingDef } from "@/lib/payments/pricing-db";
import { isUniqueViolation } from "@/lib/payments/shared";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError } from "@/lib/finance/errors";

/** ליבת חובות המדיניות (ללא תלות במסלול התשלום), כדי שמסלול הביטול יוכל להשתמש בה בלי תלות מעגלית */

type Tx = Prisma.TransactionClient;

export type PolicyDebtKind = "LATE_CANCEL" | "NO_SHOW" | "OVERRUN";

export type ApptForCharge = {
  id: string;
  userId: string;
  startTime: Date;
  endTime: Date;
  paidFromBalanceMinutes: number;
  /** המחיר הסופי שסוכם בהזמנה (כולל הנחה). null = הזמנה ישנה ללא מחיר היסטורי */
  agreedPriceAgorot: number | null;
  room: { key: RoomKey };
};

/**
 * מתג הפעלה ליצירת חובות אוטומטית בביטול מאוחר (POLICY_AUTO_DEBTS_ENABLED=true). ברירת המחדל כבויה, כדי שאפשר יהיה
 * להשאיר את המנגנון מושבת ב-Production עד להשלמת הבדיקה המשפטית. חיובים שמנהל יוזם (אי הגעה/חריגה) אינם אוטומטיים
 * ודורשים אישור מפורש, ולכן אינם תלויים במתג.
 */
export function isAutoPolicyDebtEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.POLICY_AUTO_DEBTS_ENABLED === "true";
}

/**
 * המחיר הסופי של ההזמנה לחיוב: תמונת המצב שנשמרה ביצירה (כולל ההנחה). להזמנה ישנה ללא תמונת מצב — רק מחיר שמנהל
 * הזין ואימת; לעולם לא ניחוש לפי המחירון העדכני.
 */
export function chargeBasisAgorot(appt: { agreedPriceAgorot: number | null }, verifiedPriceAgorot?: unknown): number {
  if (appt.agreedPriceAgorot != null) return appt.agreedPriceAgorot;
  if (typeof verifiedPriceAgorot === "number" && Number.isSafeInteger(verifiedPriceAgorot) && verifiedPriceAgorot > 0) return verifiedPriceAgorot;
  throw new FinanceError("להזמנה אין מחיר היסטורי שמור. יש להזין את המחיר שסוכם בהזמנה ולאשר אותו", "INVALID", { needsVerifiedPrice: true });
}

/** חיוב יחסי בגין חריגה לפי התעריף המקורי: דקות × (המחיר שסוכם ÷ משך ההזמנה), מעוגל לאגורה */
export function overrunFromAgreedAgorot(minutes: number, agreedPriceAgorot: number, bookingMinutes: number): number {
  if (!Number.isInteger(minutes) || minutes <= 0) throw new FinanceError("מספר דקות החריגה חייב להיות שלם וחיובי", "INVALID");
  if (bookingMinutes <= 0) throw new FinanceError("משך ההזמנה אינו תקין", "INVALID");
  return Math.round((minutes * agreedPriceAgorot) / bookingMinutes);
}

export const durationMinutes = (a: { startTime: Date; endTime: Date }) => Math.round((a.endTime.getTime() - a.startTime.getTime()) / 60_000);

/** מחיר מחירון של הזמנה לפי התעריף הנוכחי של החדר — לתמונת המצב בעת יצירה בלבד, לא לחיוב בדיעבד (לפי דקה, כך שגם משך שאינו ברבעי שעה מתומחר) */
export function fullBookingPriceAgorot(a: { startTime: Date; endTime: Date; room: { key: string } }, pricing: Pick<RegularPricingDef, "hourlyAgorot" | "workshopHourlyAgorot" | "roomHourlyAgorot">): number {
  return Math.round((durationMinutes(a) * hourlyAgorotFor(pricing, a.room.key)) / 60);
}

/** חיוב יחסי בגין חריגה: דקות החריגה × תעריף השעה של החדר ÷ 60, מעוגל לאגורה */
export function overrunChargeAgorot(minutes: number, hourlyAgorot: number): number {
  if (!Number.isInteger(minutes) || minutes <= 0) throw new FinanceError("מספר דקות החריגה חייב להיות שלם וחיובי", "INVALID");
  return Math.round((minutes * hourlyAgorot) / 60);
}

/** האם ההזמנה כבר מכוסה במלואה (תשלום/שעות/חוב הזמנה) ולכן חיוב ביטול מאוחר או אי הגעה יהיה חיוב כפול */
export async function isAlreadyCovered(tx: Tx, appt: ApptForCharge): Promise<boolean> {
  if (appt.paidFromBalanceMinutes > 0) return true;
  const paid = await tx.payment.count({ where: { appointmentId: appt.id, purpose: "BOOKING", status: "SUCCEEDED" } });
  if (paid > 0) return true;
  const debts = await tx.debt.findMany({ where: { OR: [{ appointmentId: appt.id }, { sourceAppointmentId: appt.id, kind: { in: ["LATE_CANCEL", "NO_SHOW"] } }] } });
  // חוב הזמנה שנמחל במלואו (למשל ע"י ביטול מוקדם) אינו "כיסוי"; כל חוב אחר כן
  return debts.some((d) => !(d.status === "WAIVED" && d.paidAgorot === 0));
}

export async function createPolicyDebt(tx: Tx, p: { appt: ApptForCharge; kind: PolicyDebtKind; amountAgorot: number; actorId: string; reason: string; linkAppointment: boolean }) {
  if (p.amountAgorot <= 0) return null;
  try {
    return await tx.debt.create({
      data: {
        userId: p.appt.userId,
        // חוב ביטול/אי הגעה נוצר רק כשאין חוב הזמנה, ולכן הקישור הייחודי להזמנה פנוי ומאפשר ויתור/תצוגה במסלולים הקיימים
        appointmentId: p.linkAppointment ? p.appt.id : null,
        sourceAppointmentId: p.appt.id,
        kind: p.kind,
        amountAgorot: p.amountAgorot,
        status: "OPEN",
        reason: p.reason,
        createdById: p.actorId,
      },
    });
  } catch (err) {
    if (isUniqueViolation(err)) return null; // כבר נוצר (בקשה מקבילה/חוזרת): אין חיוב כפול
    throw err;
  }
}

/**
 * חוב בגין ביטול מאוחר (פחות מ-24 שעות) של הזמנה מאושרת שלא שולמה. נקרא מתוך טרנזקציית הביטול.
 * לא נוצר אם ההזמנה כבר מכוסה (שולמה/נוצלו שעות/קיים חוב הזמנה), ולכן אין חיוב כפול.
 */
export async function createLateCancellationDebt(tx: Tx, p: { appt: ApptForCharge; actorId: string; env?: Record<string, string | undefined> }) {
  if (!isAutoPolicyDebtEnabled(p.env)) return null;
  if (await isAlreadyCovered(tx, p.appt)) return null;
  if (p.appt.agreedPriceAgorot == null) {
    // אין מחיר היסטורי: לא מנחשים. מתועד, ומנהל יכול ליצור את החוב ידנית עם מחיר מאומת
    await writeAudit(tx, { action: "LATE_CANCEL_DEBT_NEEDS_PRICE", userId: p.appt.userId, entityType: "Appointment", entityId: p.appt.id, outcome: "rejected", reason: "no_agreed_price_snapshot" });
    return null;
  }
  const debt = await createPolicyDebt(tx, { appt: p.appt, kind: "LATE_CANCEL", amountAgorot: p.appt.agreedPriceAgorot, actorId: p.actorId, reason: "late_cancellation_under_24h", linkAppointment: true });
  if (debt) {
    await writeAudit(tx, { action: "LATE_CANCEL_DEBT_CREATED", adminId: null, userId: p.appt.userId, entityType: "Debt", entityId: debt.id, outcome: "ok", reason: "late_cancellation_under_24h", after: { appointmentId: p.appt.id, amountAgorot: debt.amountAgorot, actorId: p.actorId } });
  }
  return debt;
}

