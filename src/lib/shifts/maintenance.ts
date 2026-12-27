import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { MANUAL_PROVIDER } from "@/lib/finance/manual-payment";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import type { PaymentProvider } from "@/lib/payments/provider";
import { audit, isUniqueViolation } from "@/lib/payments/shared";
import { monthKeyOf } from "@/lib/shifts/calendar";
import { writeAudit } from "@/lib/finance/audit";
import { CRON_STALE_RUN_MS, MAKEUP_CREDIT_VALIDITY_DAYS, SHIFT_MAINTENANCE_JOB } from "@/lib/shifts/policy";

/**
 * תחזוקת משמרות: ריצה יומית (ואפשרות להפעלה ידנית) שנותנת שעות חלופיות שטרם ניתנו ומעדכנת את הסטטוס של משמרות שהסתיימו.
 * אינה גובה, אינה יוצרת חיובים, אינה קובעת חוב ואינה משעה: משמרת משולמת בעסקה אחת מול Grow (purchase.ts).
 */

// ───────────────────────────── הרצה יומית ─────────────────────────────

export interface MaintenanceSummary {
  /** משמרות שתקופתן הסתיימה והסטטוס שלהן עודכן */
  ended: number;
  /** זיכויי שעות חלופיות שניתנו בריצה זו (רשת ביטחון להשלמה) */
  makeupGranted: number;
  errors: number;
}

export type MaintenanceResult =
  | { outcome: "ALREADY_RUNNING" }
  | { outcome: "DONE"; runId: string; status: "SUCCEEDED" | "PARTIAL" | "FAILED"; summary: MaintenanceSummary };

/** תפיסת הריצה: שורת CronRun בסטטוס RUNNING אחת לכל עבודה (אינדקס ייחודי חלקי). ריצה נטושה (stale) נלקחת */
async function acquireRun(db: PrismaClient, params: { period: string; trigger: string; now: Date }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await db.cronRun.create({ data: { job: SHIFT_MAINTENANCE_JOB, period: params.period, trigger: params.trigger, startedAt: params.now } });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const running = await db.cronRun.findFirst({ where: { job: SHIFT_MAINTENANCE_JOB, status: "RUNNING" } });
      if (running && params.now.getTime() - running.startedAt.getTime() < CRON_STALE_RUN_MS) return null;
      if (running) {
        await db.cronRun.updateMany({
          where: { id: running.id, status: "RUNNING" },
          data: { status: "FAILED", finishedAt: params.now, summary: { reason: "stale_run_taken_over" } },
        });
      }
    }
  }
  return null;
}

/**
 * אידמפוטנטית לחלוטין (Render Cron, מדי יום; הרצה חוזרת/כפולה בטוחה):
 *  1) זיכוי שעות חלופיות שטרם ניתן  2) משמרת פעילה שתאריך הסיום שלה עבר מסומנת ENDED.
 * שורות התשלום אינן משתנות: יתרה שנשארה מהסדר תשלומים קודם נשארת כפי שהיא וממשיכה להופיע בדוחות.
 * ריצה אחת בכל רגע (CronRun). כל ריצה ותוצאותיה מתועדות.
 */
export async function runShiftMaintenance(params: { trigger: string; now?: Date; db?: PrismaClient }): Promise<MaintenanceResult> {
  const { trigger, now = new Date(), db = defaultDb } = params;
  const todayIso = jerusalemTodayIso(now);
  const run = await acquireRun(db, { period: monthKeyOf(todayIso), trigger, now });
  if (!run) return { outcome: "ALREADY_RUNNING" };

  const summary: MaintenanceSummary = { ended: 0, makeupGranted: 0, errors: 0 };
  let fatal = false;
  try {
    summary.makeupGranted = (await grantMakeupCredits(db, now)).granted;
    const { count } = await db.shift.updateMany({ where: { status: "ACTIVE", endDate: { lt: todayIso } }, data: { status: "ENDED" } });
    summary.ended = count;
  } catch {
    fatal = true;
    summary.errors++;
  }

  const status = fatal ? "FAILED" : summary.errors > 0 ? "PARTIAL" : "SUCCEEDED";
  await db.cronRun.update({ where: { id: run.id }, data: { status, finishedAt: new Date(), summary: summary as never } });
  return { outcome: "DONE", runId: run.id, status, summary };
}

const RETRY_AFTER_MS = 60 * 60_000;

/**
 * לקריאה תכופה (ה-Cron של התאוששות התשלומים): מריץ תחזוקה פעם ביום (שעון ירושלים). אחרי ריצה שהצליחה היום אין ריצה
 * נוספת; אחרי ריצה שנכשלה מנסים שוב רק אחרי שעה. מחזיר null כשאין מה להריץ.
 */
export async function runShiftMaintenanceIfDue(params: { trigger: string; now?: Date; db?: PrismaClient }): Promise<MaintenanceResult | null> {
  const { now = new Date(), db = defaultDb } = params;
  const last = await db.cronRun.findFirst({ where: { job: SHIFT_MAINTENANCE_JOB }, orderBy: { startedAt: "desc" } });
  if (last) {
    if (last.status === "SUCCEEDED" && jerusalemTodayIso(last.startedAt) === jerusalemTodayIso(now)) return null;
    if (last.status !== "SUCCEEDED" && now.getTime() - last.startedAt.getTime() < RETRY_AFTER_MS) return null;
  }
  return runShiftMaintenance(params);
}

// ───────────────────────────── החזר על מופע ששולם ─────────────────────────────

/**
 * החזר חלקי על שורת תשלום ששולמה (סגירת יום מפורשת / ביטול מאושר). אידמפוטנטי לפי מפתח; לעולם לא מחזיר יותר ממה שנגבה.
 * מחזיר את הסכום שהוחזר בפועל (0 אם אין מה להחזיר או שהספק נכשל; השורה נשארת למעקב ולניסיון חוזר).
 */
export async function refundChargeAmount(params: {
  db?: PrismaClient;
  provider: PaymentProvider;
  chargeId: string;
  amountAgorot: number;
  key: string;
  reason: string;
  createdById?: string;
}): Promise<number> {
  const { db = defaultDb, provider, chargeId, amountAgorot, key, reason, createdById } = params;
  const charge = await db.shiftCharge.findUniqueOrThrow({
    where: { id: chargeId },
    include: { payment: { include: { refunds: true } }, shift: { select: { purchasePayment: { include: { refunds: true } }, debt: { select: { payments: { where: { status: "SUCCEEDED" }, include: { refunds: true }, orderBy: { createdAt: "asc" } } } } } } },
  });
  // משמרת שנרכשה מקוונת בעסקה אחת: ההחזר החלקי נגזר מהעסקה היחידה של המשמרת (בגבול הסכום ששולם)
  // משמרת בתשלום דחוי שהוסדר: ההחזר מתוך תשלום ההסדרה שנותרה בו יתרה (או זה שכבר נושא את ההחזר הזה)
  const settlements = charge.shift.debt?.payments ?? [];
  const settled = settlements.find((p) => p.refunds.some((r) => r.idempotencyKey === key)) ?? settlements.find((p) => p.amountAgorot > p.refunds.filter((r) => r.status !== "FAILED").reduce((n, r) => n + r.amountAgorot, 0));
  const payment = charge.payment ?? charge.shift.purchasePayment ?? settled;
  const manual = payment?.provider === MANUAL_PROVIDER;
  if (charge.status !== "PAID" || !payment || payment.status !== "SUCCEEDED" || (!manual && !payment.providerPaymentId)) return 0;

  const existing = payment.refunds.find((r) => r.idempotencyKey === key);
  if (existing?.status === "SUCCEEDED") return existing.amountAgorot;
  const refundedSoFar = payment.refunds.filter((r) => r.status !== "FAILED").reduce((n, r) => n + r.amountAgorot, 0);
  const amount = Math.min(amountAgorot, payment.amountAgorot - refundedSoFar);
  if (amount <= 0) return 0;

  let refund = existing;
  if (!refund) {
    try {
      refund = await db.refund.create({ data: { paymentId: payment.id, amountAgorot: amount, status: "PENDING", reason, idempotencyKey: key, createdById } });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      refund = await db.refund.findUniqueOrThrow({ where: { idempotencyKey: key } });
      if (refund.status === "SUCCEEDED") return refund.amountAgorot;
    }
  }
  // מזומן/העברה: ההחזר נכנס לתור הידני ונזקף לשורה כבר עכשיו, כדי שלא יירשם שוב
  if (manual) {
    if (!existing) await db.shiftCharge.update({ where: { id: chargeId }, data: { refundedAgorot: { increment: refund.amountAgorot } } });
    return refund.amountAgorot;
  }
  try {
    const res = await provider.refund({ providerPaymentId: payment.providerPaymentId!, amountAgorot: refund.amountAgorot, idempotencyKey: key, reason });
    if (res.status !== "SUCCEEDED") return 0;
    await db.$transaction([
      db.refund.update({ where: { id: refund.id }, data: { status: "SUCCEEDED", providerRefundId: res.providerRefundId } }),
      db.shiftCharge.update({ where: { id: chargeId }, data: { refundedAgorot: { increment: refund.amountAgorot } } }),
    ]);
    return refund.amountAgorot;
  } catch {
    await audit(payment.id, "refund", "error", "shift_refund_failed");
    return 0;
  }
}

// ───────────────────────────── שחרור משמרות של משמרת שלא אושרה ─────────────────────────────

/** משחרר משמרת שלא אושרה: מבטל את הזמנות המפגשים, מסמן את המפגשים והמשמרת כמבוטלים. לא מוחק היסטוריה */
export async function abortPendingShift(db: PrismaClient, shiftId: string, reason: string, now: Date) {
  await db.$transaction(async (tx) => {
    const occurrences = await tx.shiftOccurrence.findMany({ where: { shiftId, status: "SCHEDULED" } });
    const appointmentIds = occurrences.map((o) => o.appointmentId).filter((x): x is string => !!x);
    await tx.appointment.updateMany({ where: { id: { in: appointmentIds }, status: "CONFIRMED" }, data: { status: "CANCELLED" } });
    await tx.shiftOccurrence.updateMany({ where: { shiftId, status: "SCHEDULED" }, data: { status: "CANCELLED", statusNote: reason } });
    await tx.shift.updateMany({ where: { id: shiftId, status: "PENDING" }, data: { status: "CANCELLED", cancelledAt: now, cancelReason: reason } });
    // משמרת שלא אושרה: אין זכאות לשעות חלופיות על ימים שנסגרו לפני האישור (זיכוי ניתן רק למשמרת פעילה)
    await tx.shiftOccurrence.updateMany({ where: { shiftId, makeupStatus: "OWED", makeupCreditId: null }, data: { makeupStatus: null, statusNote: reason } });
  });
}

// ───────────────────────────── שעות חלופיות: זיכוי בדקות ─────────────────────────────

/**
 * נותן זיכוי (Credit, המנגנון הקיים של יתרות דקות) על כל מפגש שדולג בגלל סגירה ביוזמת ההנהלה: בדיוק משך המפגש שבוטל
 * (4 שעות = 240 דקות, 3 שעות = 180). רק למשמרת פעילה (לא למשמרת שעדיין ממתינה לחיוב הראשון), פעם אחת לכל מפגש
 * (אילוץ ייחודיות על makeupCreditId). אידמפוטנטי ובטוח להפעלה חוזרת/מקבילית. אינו נוגע בחיובי המשמרת.
 * הלקוח מממש את הזיכוי כמו כל יתרה: "אישור מהיתרה" בהזמנת חדר, או שיבוץ ע"י מנהל. הזיכוי פוקע אחרי MAKEUP_CREDIT_VALIDITY_DAYS.
 */
export async function grantMakeupCredits(db: PrismaClient, now: Date, filter: { shiftId?: string; date?: string } = {}): Promise<{ granted: number; minutes: number }> {
  const pending = await db.shiftOccurrence.findMany({
    where: {
      status: "SKIPPED_CLOSED_DAY",
      makeupStatus: "OWED",
      makeupCreditId: null,
      shift: { status: "ACTIVE", ...(filter.shiftId ? { id: filter.shiftId } : {}) },
      ...(filter.date ? { date: filter.date } : {}),
    },
    include: { shift: { select: { userId: true, room: { select: { key: true } } } } },
    take: 500,
  });
  let granted = 0;
  let minutes = 0;
  for (const occ of pending) {
    const duration = Math.round((occ.endTime.getTime() - occ.startTime.getTime()) / 60_000);
    if (duration <= 0) continue;
    try {
      await db.$transaction(async (tx) => {
        const credit = await tx.credit.create({
          data: {
            userId: occ.shift.userId,
            minutesTotal: duration,
            minutesRemaining: duration,
            // שעה חלופית של משמרת בחדר סדנאות מנוצלת רק בחדר סדנאות
            workshop: occ.shift.room.key === "WORKSHOP",
            expiresAt: new Date(now.getTime() + MAKEUP_CREDIT_VALIDITY_DAYS * 24 * 3_600_000),
            reason: `shift_makeup:${occ.id}`,
            sourceAppointmentId: occ.appointmentId,
          },
        });
        const { count } = await tx.shiftOccurrence.updateMany({ where: { id: occ.id, makeupStatus: "OWED", makeupCreditId: null }, data: { makeupCreditId: credit.id, makeupUpdatedAt: now } });
        if (count !== 1) throw new Error("makeup already granted");
        await writeAudit(tx, { action: "shift_makeup.granted", userId: occ.shift.userId, entityType: "ShiftOccurrence", entityId: occ.id, outcome: "ok", after: { minutes: duration, creditId: credit.id, date: occ.date } });
      });
      granted++;
      minutes += duration;
    } catch {
      // מתן כפול/מקביל נדחה באילוץ; ממשיכים לשאר המפגשים
    }
  }
  return { granted, minutes };
}
