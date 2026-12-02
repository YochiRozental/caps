import { prisma } from "@/lib/prisma";
import type { PaymentProvider } from "@/lib/payments/provider";
import { finalizePayment } from "@/lib/payments/booking-payment";
import { environmentOf } from "@/lib/payments/shared";
import { RECOVERY_MAX_AGE_MS } from "@/lib/payments/recovery";
import { writeAuditSafe } from "@/lib/finance/audit";

/**
 * טיפול מסודר בתשלומים שנשארו ממתינים מעל 48 שעות (מחוץ לחלון ההתאוששות הרגיל): בדיקת אימות אחרונה אחת דרך
 * finalizePayment הקיים (אידמפוטנטי: הפעלה חד-פעמית של כרטיסייה, בלי הפעלה כפולה), ואם עדיין ממתין — סימון חד-פעמי
 * לבירור מנהל (PaymentAttempt "stale_48h" + יומן ביקורת). לא מבטלים ולא מחייבים אוטומטית: ייתכן שהלקוח שילם, ו-Make
 * אינו מאפשר ביטול עסקה. התיעוד ללא פרטי משלם או טוקנים.
 */
export const STALE_ACTION = "stale_48h";
const DEFAULT_LIMIT = 20;

export interface StaleSummary {
  stale: number;
  resolved: number;
  flagged: number;
  errors: number;
}

export async function handleStalePendingPayments(params: { provider: PaymentProvider; now?: Date; limit?: number; dryRun?: boolean }): Promise<StaleSummary & { wouldFlag?: string[] }> {
  const now = params.now ?? new Date();
  const summary: StaleSummary = { stale: 0, resolved: 0, flagged: 0, errors: 0 };
  const candidates = await prisma.payment.findMany({
    where: {
      purpose: { in: ["BOOKING", "PACKAGE", "SHIFT_PURCHASE"] },
      status: "PENDING",
      provider: params.provider.name,
      environment: environmentOf(params.provider),
      createdAt: { lt: new Date(now.getTime() - RECOVERY_MAX_AGE_MS) },
      attempts: { none: { action: STALE_ACTION } },
    },
    select: { id: true, userId: true },
    orderBy: { createdAt: "asc" },
    take: params.limit ?? DEFAULT_LIMIT,
  });
  summary.stale = candidates.length;
  // ריצת בדיקה: רק רשימת מי היה מסומן לבירור (ועובר אימות אחרון מול Make). בלי כתיבה ובלי פנייה לספק
  if (params.dryRun) return { ...summary, wouldFlag: candidates.map((p) => p.id) };
  for (const p of candidates) {
    try {
      // הסימון קודם לאימות: גם אם האימות נכשל, התשלום לא ייבדק שוב בכל ריצה אלא יעבור לבירור מנהל
      await prisma.paymentAttempt.create({ data: { paymentId: p.id, action: STALE_ACTION, outcome: "ok" } });
      const res = await finalizePayment({ paymentId: p.id, provider: params.provider, now });
      if (res.outcome !== "PENDING") {
        summary.resolved++;
        continue;
      }
      summary.flagged++;
      await writeAuditSafe({ action: "PAYMENT_PENDING_OVER_48H", userId: p.userId, entityType: "Payment", entityId: p.id, paymentId: p.id, outcome: "unknown", reason: "pending_over_48h_needs_review" });
    } catch (err) {
      summary.errors++;
      console.error("[payments] stale pending check failed", err instanceof Error ? err.name : "unknown");
    }
  }
  return summary;
}

/** תשלומים שסומנו כממתינים מעל 48 שעות ועדיין ממתינים: לבירור מנהל (מול Grow) */
export async function listStalePendingPayments() {
  const rows = await prisma.payment.findMany({
    where: { status: "PENDING", attempts: { some: { action: STALE_ACTION } } },
    select: { id: true, purpose: true, amountAgorot: true, provider: true, createdAt: true, packageHours: true, appointmentId: true, user: { select: { id: true, name: true } } },
    orderBy: { createdAt: "asc" },
    take: 200,
  });
  return rows.map((r) => ({ ...r, createdAt: r.createdAt.toISOString() }));
}
