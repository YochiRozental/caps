import { prisma } from "@/lib/prisma";
import { toDebtView } from "@/lib/finance/debts";
import { listRefundExceptions } from "@/lib/finance/refunds";

/** משלים לשורות ההזמנות של המנהל את נתוני התשלום: חובות (כולל חובות מדיניות), תשלומים, החזרים, חריגי החזר ומשמרת */
export async function withPaymentDetails<T extends { id: string; source: string }>(rows: T[]) {
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return [];
  const [debts, payments, occurrences, exceptions] = await Promise.all([
    prisma.debt.findMany({
      where: { OR: [{ appointmentId: { in: ids } }, { sourceAppointmentId: { in: ids } }] },
      include: { user: { select: { id: true, name: true, email: true, phone: true, status: true } }, appointment: { include: { room: { select: { name: true } } } }, settlements: { orderBy: { createdAt: "asc" } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.payment.findMany({ where: { appointmentId: { in: ids } }, select: { id: true, appointmentId: true, status: true, amountAgorot: true, refunds: { select: { status: true, amountAgorot: true } } } }),
    prisma.shiftOccurrence.findMany({ where: { appointmentId: { in: ids } }, select: { appointmentId: true, shiftId: true } }),
    listRefundExceptions(),
  ]);
  return rows.map((row) => {
    const occurrence = occurrences.find((o) => o.appointmentId === row.id);
    const own = payments.filter((p) => p.appointmentId === row.id);
    // החזר מנהל: על תשלום שהצליח, עד הסכום שעוד לא הוחזר (כמו בכרטיס הכספי; השרת בודק שוב)
    const refundable = own
      .filter((p) => p.status === "SUCCEEDED")
      .map((p) => ({ paymentId: p.id, maxAgorot: p.amountAgorot - p.refunds.filter((r) => r.status !== "FAILED").reduce((n, r) => n + r.amountAgorot, 0) }))
      .find((p) => p.maxAgorot > 0);
    return {
      ...row,
      refundable: refundable ?? null,
      isSession: !!occurrence || row.source === "SHIFT",
      shiftId: occurrence?.shiftId ?? null,
      hasSucceededPayment: own.some((p) => p.status === "SUCCEEDED"),
      refunds: own.flatMap((p) => p.refunds),
      debts: debts.filter((d) => d.appointmentId === row.id || d.sourceAppointmentId === row.id).map(toDebtView),
      refundException: exceptions.find((e) => e.appointmentId === row.id) ?? null,
    };
  });
}
