import type { Prisma } from "@/generated/prisma/client";
import { debtRemaining } from "@/lib/payments/debts";

/** תצוגת כרטיסייה למנהל: משותפת לכרטיס הכספי ולמסך "ניהול כרטיסיות", כדי שלשניהם אותם נתונים ואותן פעולות */
export const packageViewInclude = { payment: { select: { provider: true, manualMethod: true, discountAgorot: true, adminDiscountAgorot: true } }, debt: { select: { id: true, status: true, amountAgorot: true, paidAgorot: true, waivedAgorot: true } } } satisfies Prisma.HoursPackageInclude;

type PackageRow = Prisma.HoursPackageGetPayload<{ include: typeof packageViewInclude }>;
type AdjustmentRow = Prisma.PackageAdjustmentGetPayload<object>;

export function toPackageView(p: PackageRow, adjustments: AdjustmentRow[], now: Date) {
  /** כרטיסיית מתנה: בלי תשלום ובלי חוב, במחיר 0, ולא התקבלה בהעברה */
  const gift = !p.paymentId && !p.debt && !p.transferredFromPackageId && p.pricePaidAgorot === 0;
  return {
    id: p.id,
    hours: p.hours,
    pricePaidAgorot: p.pricePaidAgorot,
    minutesRemaining: p.minutesRemaining,
    minutesTotal: p.minutesTotal,
    purchasedAt: p.purchasedAt.toISOString(),
    expiresAt: p.expiresAt.toISOString(),
    expired: p.expiresAt.getTime() <= now.getTime(),
    cancelledAt: p.cancelledAt?.toISOString() ?? null,
    workshop: p.workshop,
    /** יש מקור כספי לחישוב החזר: תשלום ישיר, או חוב של תשלום דחוי */
    hasPayment: !!p.paymentId || !!p.debt || gift,
    debt: p.debt ? { id: p.debt.id, status: p.debt.status, remainingAgorot: debtRemaining(p.debt) } : null,
    hasHourlySnapshot: p.regularHourlyAgorotAtPurchase != null,
    transferredFromPackageId: p.transferredFromPackageId,
    source: p.transferredFromPackageId ? "TRANSFER" : gift ? "GIFT" : p.debt ? "DEFERRED" : p.payment?.provider === "manual" ? `MANUAL_${p.payment.manualMethod ?? ""}` : "ONLINE",
    discountAgorot: (p.payment?.discountAgorot ?? 0) + (p.payment?.adminDiscountAgorot ?? 0),
    history: adjustments
      .filter((a) => a.packageId === p.id)
      .map((a) => ({ id: a.id, kind: a.kind, reason: a.reason, minutes: a.minutes, previousExpiresAt: a.previousExpiresAt?.toISOString() ?? null, newExpiresAt: a.newExpiresAt?.toISOString() ?? null, createdAt: a.createdAt.toISOString() })),
  };
}
