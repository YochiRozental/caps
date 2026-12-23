import { prisma } from "@/lib/prisma";
import { msg } from "@/lib/booking-messages";
import { applyDebtPayment, assertPayable, debtAppointmentId, lockDebt } from "@/lib/finance/debts";
import { maxPaymentsForAmount } from "@/lib/payments/installments";
import { assertAdminBookingPaymentAllowed, assertOnlinePackageAllowed, assertOnlineShiftPaymentAllowed } from "@/lib/payments/online-scope";
import { sendOpsAlertOnce } from "@/lib/payments/ops-alerts";
import { debtRemaining } from "@/lib/payments/debts";
import type { PaymentProvider } from "@/lib/payments/provider";
import { providerFor } from "@/lib/payments/provider-for";
import { PaymentFlowError, audit, environmentOf, isUniqueViolation, lockPaymentRow } from "@/lib/payments/shared";

/**
 * תשלום באשראי (Grow) על חוב של תשלום דחוי, שמנהל פותח עבור הלקוח. Payment אחד (purpose = DEBT) שמקושר לחוב; החוב
 * מסומן כמשולם רק אחרי אימות בצד השרת. אינו יוצר הזמנה, כרטיסייה או ססיה נוספת. קישור פתוח אחד לכל חוב (אינדקס במסד),
 * ותשלום שמגיע אחרי שהחוב כבר נסגר בדרך אחרת מוחזר ולא נספר פעמיים.
 */

export type DebtFinalizeOutcome =
  | "DEBT_SETTLED"
  | "ALREADY_SETTLED"
  | "PENDING"
  | "PAYMENT_FAILED"
  | "PAYMENT_CANCELLED"
  | "AMOUNT_MISMATCH"
  /** שולם אבל החוב כבר נסגר (או ירד מתחת לסכום): הוחזר, או נרשם החזר ממתין */
  | "DEBT_ALREADY_CLOSED_REFUND";

export interface DebtFinalizeResult {
  outcome: DebtFinalizeOutcome;
  paymentId: string;
  debtId?: string;
}

export async function startDebtCardPayment(params: { debtId: string; adminId: string; provider: PaymentProvider; now?: Date }) {
  const { debtId, adminId, provider } = params;
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") throw new PaymentFlowError(msg("ADMIN_ONLY"), "FORBIDDEN");

  const debt = await prisma.debt.findUnique({ where: { id: debtId }, include: { package: true, shift: { select: { id: true } } } });
  if (!debt) throw new PaymentFlowError(msg("PAYMENT_NOT_FOUND"), "NOT_FOUND");
  // אותם שערי הפעלה כמו לרכישה המקורית מאותו סוג: תשלום חוב אינו פותח מסלול אשראי שאינו פעיל
  if (debt.package) assertOnlinePackageAllowed(provider, debt.package.hours, debt.package.workshop);
  else if (debt.shift) assertOnlineShiftPaymentAllowed(provider);
  else assertAdminBookingPaymentAllowed(provider);

  const payment = await prisma.$transaction(async (tx) => {
    const locked = await lockDebt(tx, debtId);
    const remaining = debtRemaining(locked);
    assertPayable(locked, Math.max(1, remaining));
    const open = await tx.payment.findFirst({ where: { debtId, purpose: "DEBT", status: "PENDING" } });
    if (open) {
      if (open.amountAgorot === remaining && open.provider === provider.name) return open;
      throw new PaymentFlowError("קיים קישור תשלום קודם לחוב זה בסכום אחר. יש לבטל אותו לפני פתיחת חדש", "CONFLICT");
    }
    const attempts = await tx.payment.count({ where: { debtId, purpose: "DEBT" } });
    return tx.payment.create({
      data: {
        userId: locked.userId,
        purpose: "DEBT",
        debtId,
        appointmentId: debtAppointmentId(locked),
        amountAgorot: remaining,
        status: "PENDING",
        environment: environmentOf(provider),
        provider: provider.name,
        idempotencyKey: `debt-card:${debtId}:${attempts + 1}`,
        manualRecordedById: adminId,
      },
    });
  });

  const installments = !!debt.package || !!debt.shift;
  const request = await provider.createPaymentRequest(debtPaymentRequest(payment, installments));
  if (!payment.providerPaymentId) {
    await prisma.payment.updateMany({ where: { id: payment.id, providerPaymentId: null }, data: { providerPaymentId: request.providerPaymentId } });
    await audit(payment.id, "create", "ok");
  }
  return { paymentId: payment.id, checkoutUrl: request.checkoutUrl, amountAgorot: payment.amountAgorot };
}

/** בקשת התשלום לספק. זהה בכל ניסיון (אידמפוטנטיות); פריסה לתשלומים כמו ברכישה המקורית (כרטיסייה/ססיה בלבד) */
export function debtPaymentRequest(payment: { id: string; debtId: string | null; userId: string; amountAgorot: number; idempotencyKey: string }, installments: boolean) {
  return {
    amountAgorot: payment.amountAgorot,
    currency: "ILS" as const,
    description: "תשלום על חוב (תשלום דחוי)",
    idempotencyKey: payment.idempotencyKey,
    customerRef: payment.userId,
    metadata: {
      debtId: payment.debtId!,
      paymentId: payment.id,
      // הסינון בתרחיש Make מכיר רק PACKAGE/BOOKING
      debtPurpose: installments ? "PACKAGE" : "BOOKING",
      ...(installments ? { maxPayments: String(maxPaymentsForAmount(payment.amountAgorot)) } : {}),
    } as Record<string, string>,
  };
}

export async function finalizeDebtPayment(params: { paymentId: string; provider: PaymentProvider; now?: Date }): Promise<DebtFinalizeResult> {
  const { paymentId, now = new Date() } = params;
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { debtSettlement: true } });
  if (!payment || payment.purpose !== "DEBT" || !payment.debtId) throw new PaymentFlowError(msg("PAYMENT_NOT_FOUND"), "NOT_FOUND");
  // פעולה על עסקה קיימת נעשית מול הספק ששמור עליה (אפיון §3.5)
  const provider = await providerFor(prisma, payment.provider, params.provider);
  if (payment.provider !== provider.name || payment.environment !== environmentOf(provider)) throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
  const debtId = payment.debtId;
  const result = (outcome: DebtFinalizeOutcome): DebtFinalizeResult => ({ outcome, paymentId, debtId });
  if (payment.debtSettlement) return result("ALREADY_SETTLED");
  if (!payment.providerPaymentId) return result("PENDING");

  const verified = await provider.getPaymentStatus(payment.providerPaymentId);
  if (verified.providerPaymentId !== payment.providerPaymentId) throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
  if (verified.status !== "SUCCEEDED") {
    if (payment.status === "CANCELLED") return result("PAYMENT_CANCELLED");
    if (verified.status === "PENDING") return result("PENDING");
    await prisma.payment.updateMany({ where: { id: paymentId, status: "PENDING" }, data: { status: verified.status === "FAILED" ? "FAILED" : "CANCELLED", failureCode: verified.failureCode ?? null } });
    return result(verified.status === "FAILED" ? "PAYMENT_FAILED" : "PAYMENT_CANCELLED");
  }
  if (verified.amountAgorot !== payment.amountAgorot) {
    await audit(paymentId, "status", "error", "amount_mismatch");
    return result("AMOUNT_MISMATCH");
  }
  if ((verified.refundedAgorot ?? 0) > 0) return result("DEBT_ALREADY_CLOSED_REFUND");

  const applied = await prisma.$transaction(async (tx) => {
    const debt = await lockDebt(tx, debtId);
    await lockPaymentRow(tx, paymentId);
    if (await tx.debtSettlement.findUnique({ where: { paymentId } })) return "ALREADY" as const;
    await tx.payment.update({ where: { id: paymentId }, data: { status: "SUCCEEDED", paidAt: payment.paidAt ?? now, failureCode: null } });
    // תשלום מקישור שבוטל, או חוב שכבר נסגר/הצטמצם: הכסף התקבל אך אינו מסדיר דבר ויוחזר
    const open = debt.status === "OPEN" || debt.status === "IN_REVIEW";
    if (payment.status === "CANCELLED" || !open || payment.amountAgorot > debtRemaining(debt)) return "EXCESS" as const;
    await applyDebtPayment(tx, debt, {
      amountAgorot: payment.amountAgorot,
      method: "CARD",
      paymentId,
      reference: null,
      note: null,
      adminId: payment.manualRecordedById ?? debt.createdById,
      idempotencyKey: `debt-card-settle:${paymentId}`,
      now,
    });
    return "SETTLED" as const;
  });

  if (applied === "ALREADY") return result("ALREADY_SETTLED");
  if (applied === "SETTLED") {
    await audit(paymentId, "status", "ok", "debt_settled");
    return result("DEBT_SETTLED");
  }
  // ההחזר נרשם בתור הקיים (ואם הספק תומך, מבוצע). שגיאה משאירה אותו ממתין, עם התראה למנהל
  const { refundPaymentFull } = await import("@/lib/payments/booking-payment");
  try {
    await refundPaymentFull({ paymentId, provider, reason: "debt_already_closed" });
  } catch {
    await sendOpsAlertOnce({ kind: "BOOKING_REFUND_NEEDED", paymentId, environment: provider.environment, amountAgorot: payment.amountAgorot, now });
  }
  return result("DEBT_ALREADY_CLOSED_REFUND");
}

/**
 * ביטול קישור אשראי פתוח על חוב (כדי לרשום תשלום אחר). קודם מאמתים שלא שולם. קישור שהספק אינו מאפשר לסגור מסומן כמבוטל
 * אצלנו: אם ישולם בהמשך, הכסף יוחזר (ראו finalizeDebtPayment).
 */
export async function cancelDebtCardPayment(params: { debtId: string; provider: PaymentProvider; now?: Date }) {
  const open = await prisma.payment.findFirst({ where: { debtId: params.debtId, purpose: "DEBT", status: "PENDING" } });
  if (!open) return { cancelled: false, outcome: null };
  const verified = await finalizeDebtPayment({ paymentId: open.id, provider: params.provider, now: params.now });
  if (verified.outcome !== "PENDING") return { cancelled: false, outcome: verified.outcome };
  if (open.providerPaymentId) await params.provider.cancelPayment(open.providerPaymentId).catch(() => {});
  const { count } = await prisma.payment.updateMany({ where: { id: open.id, status: "PENDING" }, data: { status: "CANCELLED" } }).catch((err) => {
    if (isUniqueViolation(err)) return { count: 0 };
    throw err;
  });
  if (count === 1) await audit(open.id, "cancel", "ok", "debt_link_cancelled");
  return { cancelled: count === 1, outcome: null };
}
