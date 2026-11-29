import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { lockPaymentRow, lockUserBalances, isUniqueViolation } from "@/lib/payments/shared";
import { packageExpiry, packageMinutes, findHoursPackage } from "@/lib/payments/pricing";
import { getRegularPricing, packageOptionsFor } from "@/lib/payments/pricing-db";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError, requireAgorot, requireClientKey, requireReason } from "@/lib/finance/errors";
import { refundableAgorot } from "@/lib/finance/refunds";

/**
 * פעולות מנהל על כרטיסיות (שעות): הארכת תוקף, העברת יתרה בין לקוחות, הפעלה ידנית אחרי תשלום במזומן/העברה,
 * מחשבון החזר לכרטיסייה שנוצלה חלקית, ביטול עם החזר, ותיעוד החזר שבוצע ידנית ב-Grow.
 * עקרונות: כל פעולה טרנזקציונית תחת נעילות היתרות/התשלום הקיימות, מתועדת ביומן הביקורת ובהיסטוריית הכרטיסייה,
 * ולעולם אינה יוצרת שעות חדשות, יתרה שלילית או עסקת Grow. ההחזר הכספי הוא הצעה למנהל בלבד; אין החזר אוטומטי.
 */

type Tx = Prisma.TransactionClient;

export const MANUAL_PROVIDER = "manual";
export const MANUAL_METHODS = ["CASH", "BANK_TRANSFER"] as const;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

async function lockPackage(tx: Tx, packageId: string) {
  const pkg = await tx.hoursPackage.findUnique({ where: { id: packageId } });
  if (!pkg) throw new FinanceError("הכרטיסייה לא נמצאה", "NOT_FOUND");
  // סדר נעילות כבשאר הזרימות: תשלום ואחר כך יתרות הלקוח
  if (pkg.paymentId) await lockPaymentRow(tx, pkg.paymentId);
  await lockUserBalances(tx, pkg.userId);
  return tx.hoursPackage.findUniqueOrThrow({ where: { id: packageId } });
}

function parseDate(value: unknown, label: string): Date {
  const d = typeof value === "string" ? new Date(value) : value instanceof Date ? value : null;
  if (!d || Number.isNaN(d.getTime())) throw new FinanceError(`${label} לא תקין`, "INVALID");
  return d;
}

// ───────────────────────────── הארכת תוקף ─────────────────────────────

/** הארכת תוקף במקרה חריג: תאריך תפוגה חדש מאוחר מהנוכחי, סיבה חובה; ההיסטוריה (לפני/אחרי, מנהל, מועד) נשמרת */
export async function extendPackageExpiry(input: { packageId: string; adminId: string; newExpiresAt: unknown; reason: unknown }) {
  const reason = requireReason(input.reason);
  const newExpiresAt = parseDate(input.newExpiresAt, "תאריך התפוגה");
  return prisma.$transaction(async (tx) => {
    const pkg = await lockPackage(tx, input.packageId);
    if (pkg.cancelledAt) throw new FinanceError("הכרטיסייה בוטלה", "CONFLICT");
    if (newExpiresAt.getTime() <= pkg.expiresAt.getTime()) throw new FinanceError("תאריך התפוגה החדש חייב להיות מאוחר מהתאריך הנוכחי", "INVALID");
    await tx.hoursPackage.update({ where: { id: pkg.id }, data: { expiresAt: newExpiresAt } });
    await tx.packageAdjustment.create({ data: { packageId: pkg.id, kind: "EXTEND", adminId: input.adminId, reason, previousExpiresAt: pkg.expiresAt, newExpiresAt } });
    await writeAudit(tx, { action: "PACKAGE_EXPIRY_EXTENDED", adminId: input.adminId, userId: pkg.userId, entityType: "HoursPackage", entityId: pkg.id, paymentId: pkg.paymentId, outcome: "ok", reason, before: { expiresAt: pkg.expiresAt }, after: { expiresAt: newExpiresAt } });
    return { packageId: pkg.id, previousExpiresAt: pkg.expiresAt, expiresAt: newExpiresAt };
  });
}

// ───────────────────────────── העברת יתרה ─────────────────────────────

/**
 * העברת יתרה (מלאה או חלקית) מכרטיסייה של לקוח אחד ללקוח אחר, באישור מנהל. הדקות יורדות מהמקור ונוצרת כרטיסייה חדשה
 * ליעד באותו סוג (רגיל/סדנאות) ובאותו תוקף מקורי, בלי תשלום משויך (paymentId = null): התשלום ובעלותו נשארים במקור.
 * סכום הדקות לפני ואחרי זהה (אין שעות חדשות). אידמפוטנטי לפי clientKey; העברות מקבילות מסודרות בטור תחת נעילה.
 */
export async function transferPackageBalance(input: { packageId: string; adminId: string; toUserId: string; minutes: unknown; reason: unknown; clientKey: unknown; now?: Date }) {
  const reason = requireReason(input.reason);
  const clientKey = requireClientKey(input.clientKey);
  const minutes = input.minutes;
  if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes <= 0) throw new FinanceError("מספר הדקות להעברה חייב להיות שלם וחיובי", "INVALID");
  const now = input.now ?? new Date();
  const idempotencyKey = `pkg-transfer:${input.packageId}:${clientKey}`;

  const target = await prisma.user.findUnique({ where: { id: input.toUserId }, select: { id: true, role: true } });
  if (!target || target.role !== "CLIENT") throw new FinanceError("לקוח היעד לא נמצא", "NOT_FOUND");

  try {
    return await prisma.$transaction(async (tx) => {
      const replay = await tx.packageAdjustment.findUnique({ where: { idempotencyKey } });
      if (replay) return { sourcePackageId: input.packageId, targetPackageId: replay.counterpartPackageId!, minutes: replay.minutes!, replayed: true };
      const pkg = await lockPackage(tx, input.packageId);
      if (pkg.userId === target.id) throw new FinanceError("לא ניתן להעביר יתרה לאותו לקוח", "INVALID");
      // נעילת יתרות היעד אחרי המקור (העברה הפוכה מקבילה תחכה לנעילת שורת התשלום של המקור או תיכשל בבדיקה)
      await lockUserBalances(tx, target.id);
      if (pkg.cancelledAt) throw new FinanceError("הכרטיסייה בוטלה", "CONFLICT");
      if (pkg.expiresAt.getTime() <= now.getTime()) throw new FinanceError("הכרטיסייה פגה; יש להאריך תוקף לפני העברה", "CONFLICT");
      if (minutes > pkg.minutesRemaining) throw new FinanceError("אין מספיק יתרה בכרטיסייה להעברה", "INVALID", { minutesRemaining: pkg.minutesRemaining });

      const { count } = await tx.hoursPackage.updateMany({ where: { id: pkg.id, minutesRemaining: { gte: minutes } }, data: { minutesRemaining: { decrement: minutes } } });
      if (count !== 1) throw new FinanceError("היתרה השתנתה, נסו שוב", "CONFLICT");
      const created = await tx.hoursPackage.create({
        data: {
          userId: target.id,
          hours: Math.ceil(minutes / 60),
          workshop: pkg.workshop,
          pricePaidAgorot: 0,
          minutesTotal: minutes,
          minutesRemaining: minutes,
          purchasedAt: now,
          expiresAt: pkg.expiresAt,
          regularHourlyAgorotAtPurchase: pkg.regularHourlyAgorotAtPurchase,
          transferredFromPackageId: pkg.id,
        },
      });
      await tx.packageAdjustment.create({ data: { packageId: pkg.id, kind: "TRANSFER_OUT", adminId: input.adminId, reason, minutes, counterpartPackageId: created.id, counterpartUserId: target.id, idempotencyKey } });
      await tx.packageAdjustment.create({ data: { packageId: created.id, kind: "TRANSFER_IN", adminId: input.adminId, reason, minutes, counterpartPackageId: pkg.id, counterpartUserId: pkg.userId } });
      await writeAudit(tx, { action: "PACKAGE_BALANCE_TRANSFERRED", adminId: input.adminId, userId: pkg.userId, entityType: "HoursPackage", entityId: pkg.id, paymentId: pkg.paymentId, outcome: "ok", reason, before: { minutesRemaining: pkg.minutesRemaining }, after: { minutesRemaining: pkg.minutesRemaining - minutes, minutes, toUserId: target.id, targetPackageId: created.id } });
      return { sourcePackageId: pkg.id, targetPackageId: created.id, minutes, replayed: false };
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const replay = await prisma.packageAdjustment.findUniqueOrThrow({ where: { idempotencyKey } });
    return { sourcePackageId: input.packageId, targetPackageId: replay.counterpartPackageId!, minutes: replay.minutes!, replayed: true };
  }
}

/** דקות שהועברו מהכרטיסייה ללקוחות אחרים (נטו) */
async function transferredOutMinutes(db: Pick<Tx, "packageAdjustment">, packageId: string) {
  const rows = await db.packageAdjustment.findMany({ where: { packageId, kind: "TRANSFER_OUT" }, select: { minutes: true } });
  return rows.reduce((n, r) => n + (r.minutes ?? 0), 0);
}

// ───────────────────────────── רכישה ידנית ─────────────────────────────

/**
 * הפעלת כרטיסייה אחרי תשלום במזומן או בהעברה בנקאית. דורש אישור מפורש שהתשלום התקבל, ומתעד סכום, אמצעי, מועד ומנהל
 * על Payment בתשתית הקיימת (provider = "manual", ללא עסקת Grow וללא קריאה לספק). המחיר המוצע נלקח מהמחירון; סכום אחר
 * מותר (למשל הנחה שסוכמה) ונרשם. אידמפוטנטי לפי clientKey.
 */
export async function activateManualPurchase(input: {
  userId: string;
  adminId: string;
  hours: unknown;
  workshop?: unknown;
  amountAgorot: unknown;
  method: unknown;
  paidOn: unknown;
  reference?: unknown;
  confirmReceived: unknown;
  clientKey: unknown;
  environment?: "SANDBOX" | "LIVE";
  now?: Date;
}) {
  if (input.confirmReceived !== true) throw new FinanceError("יש לאשר במפורש שהתשלום התקבל", "INVALID");
  const clientKey = requireClientKey(input.clientKey);
  const amountAgorot = requireAgorot(input.amountAgorot);
  if (!MANUAL_METHODS.includes(input.method as (typeof MANUAL_METHODS)[number])) throw new FinanceError("אמצעי תשלום לא תקין (מזומן או העברה בנקאית)", "INVALID");
  const paidOn = typeof input.paidOn === "string" && ISO_DATE.test(input.paidOn) ? input.paidOn : null;
  if (!paidOn) throw new FinanceError("יש להזין את מועד קבלת התשלום", "INVALID");
  const reference = typeof input.reference === "string" ? input.reference.trim().slice(0, 120) : "";
  if (input.method === "BANK_TRANSFER" && reference.length < 3) throw new FinanceError("להעברה בנקאית יש להזין אסמכתה", "INVALID");
  const workshop = input.workshop === true;
  const now = input.now ?? new Date();

  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { role: true } });
  if (!user || user.role !== "CLIENT") throw new FinanceError("הלקוח לא נמצא", "NOT_FOUND");
  const pricing = await getRegularPricing();
  const option = typeof input.hours === "number" ? findHoursPackage(input.hours, packageOptionsFor(pricing, workshop)) : undefined;
  if (!option) throw new FinanceError("כרטיסייה לא קיימת במחירון", "INVALID");

  const idempotencyKey = `manual-package:${input.userId}:${clientKey}`;
  const existing = await prisma.payment.findUnique({ where: { idempotencyKey }, include: { hoursPackage: true } });
  if (existing?.hoursPackage) return { paymentId: existing.id, packageId: existing.hoursPackage.id, replayed: true, listPriceAgorot: option.priceAgorot };

  try {
    return await prisma.$transaction(async (tx) => {
      await lockUserBalances(tx, input.userId);
      const payment = await tx.payment.create({
        data: {
          userId: input.userId,
          purpose: "PACKAGE",
          amountAgorot,
          status: "SUCCEEDED",
          environment: input.environment ?? "LIVE",
          provider: MANUAL_PROVIDER,
          idempotencyKey,
          packageHours: option.hours,
          packageWorkshop: workshop,
          paidAt: now,
          manualMethod: input.method as string,
          manualPaidOn: paidOn,
          manualReference: reference || null,
          manualRecordedById: input.adminId,
        },
      });
      const pkg = await tx.hoursPackage.create({
        data: {
          userId: input.userId,
          hours: option.hours,
          workshop,
          pricePaidAgorot: amountAgorot,
          minutesTotal: packageMinutes(option.hours),
          minutesRemaining: packageMinutes(option.hours),
          purchasedAt: now,
          expiresAt: packageExpiry(now),
          paymentId: payment.id,
          regularHourlyAgorotAtPurchase: workshop ? pricing.workshopHourlyAgorot : pricing.hourlyAgorot,
        },
      });
      const reason = `${input.method}${reference ? ` ${reference}` : ""} (${paidOn})`;
      await tx.packageAdjustment.create({ data: { packageId: pkg.id, kind: "MANUAL_ACTIVATION", adminId: input.adminId, reason } });
      await writeAudit(tx, { action: "PACKAGE_MANUAL_PURCHASE", adminId: input.adminId, userId: input.userId, entityType: "HoursPackage", entityId: pkg.id, paymentId: payment.id, outcome: "ok", reason, after: { hours: option.hours, workshop, amountAgorot, listPriceAgorot: option.priceAgorot, method: input.method as string, paidOn } });
      return { paymentId: payment.id, packageId: pkg.id, replayed: false, listPriceAgorot: option.priceAgorot };
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const again = await prisma.payment.findUniqueOrThrow({ where: { idempotencyKey }, include: { hoursPackage: true } });
    return { paymentId: again.id, packageId: again.hoursPackage!.id, replayed: true, listPriceAgorot: option.priceAgorot };
  }
}

// ───────────────────────────── מחשבון החזר ─────────────────────────────

export interface PackageRefundQuote {
  packageId: string;
  paidAgorot: number;
  /** מחיר השעה הרגילה ששימש לחישוב, ומקורו: snapshot ברכישה או מחיר מאומת שהמנהל הזין */
  hourlyAgorot: number;
  hourlySource: "SNAPSHOT" | "ADMIN_VERIFIED";
  /** דקות שנוצלו מבחינת הכסף של הרוכש: כולל דקות שהועברו ללקוח אחר */
  usedMinutes: number;
  transferredOutMinutes: number;
  minutesRemaining: number;
  usedValueAgorot: number;
  previousRefundsAgorot: number;
  /** ההחזר המוצע: לא פחות מאפס ולא יותר ממה שניתן עוד להחזיר. הצעה בלבד */
  suggestedRefundAgorot: number;
  refundableAgorot: number;
}

/**
 * הצעת החזר = הסכום ששולם בפועל − שווי השעות שנוצלו (לפי מחיר שעה רגילה של סוג החלל במועד הרכישה) − החזרים קודמים,
 * בין 0 לבין הסכום שעוד ניתן להחזיר. כרטיסייה ישנה ללא snapshot מחייבת מחיר שעה מאומת מהמנהל.
 * כרטיסייה שהתקבלה בהעברה אינה מקור כספי (אין לה תשלום): ההחזר, אם בכלל, מחושב על כרטיסיית המקור.
 */
export async function quotePackageRefund(input: { packageId: string; verifiedHourlyAgorot?: unknown }, db: Pick<Tx, "hoursPackage" | "packageAdjustment" | "payment"> = prisma): Promise<PackageRefundQuote> {
  const pkg = await db.hoursPackage.findUnique({ where: { id: input.packageId } });
  if (!pkg) throw new FinanceError("הכרטיסייה לא נמצאה", "NOT_FOUND");
  if (!pkg.paymentId) throw new FinanceError("לכרטיסייה זו אין תשלום משויך (למשל התקבלה בהעברה). ההחזר מחושב על כרטיסיית המקור", "INVALID");
  const payment = await db.payment.findUniqueOrThrow({ where: { id: pkg.paymentId }, include: { refunds: true } });
  if (payment.status !== "SUCCEEDED") throw new FinanceError("התשלום על הכרטיסייה לא הושלם", "INVALID");

  let hourlyAgorot: number;
  let hourlySource: PackageRefundQuote["hourlySource"];
  if (input.verifiedHourlyAgorot !== undefined && input.verifiedHourlyAgorot !== null && pkg.regularHourlyAgorotAtPurchase == null) {
    hourlyAgorot = requireAgorot(input.verifiedHourlyAgorot, "מחיר השעה המאומת");
    hourlySource = "ADMIN_VERIFIED";
  } else if (pkg.regularHourlyAgorotAtPurchase != null) {
    hourlyAgorot = pkg.regularHourlyAgorotAtPurchase;
    hourlySource = "SNAPSHOT";
  } else {
    throw new FinanceError("אין נתון מחיר שעה ממועד הרכישה. יש להזין מחיר שעה רגילה מאומת", "INVALID", { needsVerifiedHourly: true });
  }

  const transferred = await transferredOutMinutes(db, pkg.id);
  const usedMinutes = Math.max(0, pkg.minutesTotal - pkg.minutesRemaining);
  const usedValueAgorot = Math.round((usedMinutes * hourlyAgorot) / 60);
  const previousRefundsAgorot = payment.refunds.filter((r) => r.status !== "FAILED").reduce((n, r) => n + r.amountAgorot, 0);
  const refundable = refundableAgorot(payment);
  const suggested = Math.min(refundable, Math.max(0, payment.amountAgorot - usedValueAgorot - previousRefundsAgorot));
  return {
    packageId: pkg.id,
    paidAgorot: payment.amountAgorot,
    hourlyAgorot,
    hourlySource,
    usedMinutes,
    transferredOutMinutes: transferred,
    minutesRemaining: pkg.minutesRemaining,
    usedValueAgorot,
    previousRefundsAgorot,
    suggestedRefundAgorot: suggested,
    refundableAgorot: refundable,
  };
}

/**
 * ביטול כרטיסייה ע"י מנהל עם החזר: היתרה מאופסת באותה טרנזקציה שבה נרשם ההחזר (אין כסף ושעות גם יחד), וההחזר נרשם
 * כ"ממתין" לטיפול ידני ב-Grow — לא נשלחת קריאה לספק. סכום שונה מההצעה מחייב סיבת חריגה (למשל דרישת דין).
 */
export async function cancelPackageWithRefund(input: { packageId: string; adminId: string; refundAgorot: unknown; verifiedHourlyAgorot?: unknown; reason: unknown; overrideReason?: unknown; clientKey: unknown; now?: Date }) {
  const reason = requireReason(input.reason);
  const clientKey = requireClientKey(input.clientKey);
  const refundAgorot = input.refundAgorot === 0 ? 0 : requireAgorot(input.refundAgorot, "סכום ההחזר");
  const now = input.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const pkg = await lockPackage(tx, input.packageId);
    if (pkg.cancelledAt) throw new FinanceError("הכרטיסייה כבר בוטלה", "CONFLICT");
    const quote = await quotePackageRefund({ packageId: pkg.id, verifiedHourlyAgorot: input.verifiedHourlyAgorot }, tx);
    const override = typeof input.overrideReason === "string" ? input.overrideReason.trim() : "";
    if (refundAgorot !== quote.suggestedRefundAgorot && override.length < 3) {
      throw new FinanceError("סכום ההחזר שונה מההצעה. יש לתעד סיבת חריגה", "INVALID", { suggestedRefundAgorot: quote.suggestedRefundAgorot });
    }
    if (refundAgorot > quote.refundableAgorot) throw new FinanceError("סכום ההחזר גדול מהסכום הניתן להחזר", "INVALID", { refundableAgorot: quote.refundableAgorot });

    const forfeited = pkg.minutesRemaining;
    await tx.hoursPackage.update({ where: { id: pkg.id }, data: { minutesRemaining: 0, cancelledAt: now, cancelledById: input.adminId } });
    if (forfeited > 0) await tx.packageUsage.create({ data: { packageId: pkg.id, kind: "CONSUME", minutes: forfeited } });
    let refundId: string | null = null;
    if (refundAgorot > 0) {
      const refund = await tx.refund.create({ data: { paymentId: pkg.paymentId!, amountAgorot: refundAgorot, status: "PENDING", reason: `package_cancel_admin:${pkg.id}`, idempotencyKey: `pkg-cancel-admin:${pkg.id}:${clientKey}`, createdById: input.adminId } });
      refundId = refund.id;
    }
    const fullReason = override ? `${reason} | חריגה: ${override.slice(0, 300)}` : reason;
    await tx.packageAdjustment.create({ data: { packageId: pkg.id, kind: "CANCEL_REFUND", adminId: input.adminId, reason: fullReason, minutes: forfeited } });
    await writeAudit(tx, { action: "PACKAGE_CANCELLED_WITH_REFUND", adminId: input.adminId, userId: pkg.userId, entityType: "HoursPackage", entityId: pkg.id, paymentId: pkg.paymentId, outcome: "ok", reason: fullReason, before: { minutesRemaining: forfeited }, after: { refundAgorot, suggestedRefundAgorot: quote.suggestedRefundAgorot, hourlyAgorot: quote.hourlyAgorot, hourlySource: quote.hourlySource, override: !!override } });
    return { packageId: pkg.id, refundId, refundAgorot, suggestedRefundAgorot: quote.suggestedRefundAgorot, forfeitedMinutes: forfeited };
  });
}

// ───────────────────────────── החזרים ידניים ב-Grow ─────────────────────────────

/** ספקים שאין להם החזר אוטומטי: כל החזר בהם מטופל ידנית ב-Grow ומתועד כאן */
const MANUAL_REFUND_PROVIDERS = ["make-grow", MANUAL_PROVIDER];

export type ManualRefundState = "PENDING_MANUAL" | "COMPLETED" | "FAILED";

/** תור ההחזרים הממתינים לטיפול ידני (בקשה שנרשמה וטרם בוצעה בפועל). ללקוח לא מוצג "הושלם" לפני התיעוד */
export async function listManualRefundQueue() {
  const rows = await prisma.refund.findMany({
    where: { status: "PENDING", payment: { provider: { in: MANUAL_REFUND_PROVIDERS } } },
    include: { payment: { select: { id: true, userId: true, purpose: true, amountAgorot: true, provider: true, providerPaymentId: true, appointmentId: true, user: { select: { id: true, name: true } } } } },
    orderBy: { createdAt: "asc" },
    take: 300,
  });
  return rows.map((r) => ({
    refundId: r.id,
    state: "PENDING_MANUAL" as ManualRefundState,
    amountAgorot: r.amountAgorot,
    reason: r.reason,
    requestedAt: r.createdAt.toISOString(),
    payment: { id: r.payment.id, purpose: r.payment.purpose, amountAgorot: r.payment.amountAgorot, provider: r.payment.provider, appointmentId: r.payment.appointmentId, hasProviderTransaction: !!r.payment.providerPaymentId },
    user: r.payment.user,
  }));
}

/**
 * תיעוד החזר שבוצע בפועל במערכת Grow: סכום (עד סכום הבקשה), מועד ואסמכתה. ההחזר מסומן כמוצלח באותה טרנזקציה,
 * ולכן אין רישום כפול (ManualRefundRecord ייחודי להחזר + תנאי סטטוס PENDING). אם כל סכום התשלום הוחזר, ההזמנה
 * המשויכת מסומנת כ"הוחזרה" כמו במסלול האוטומטי. מצב ההזמנה והיתרות כבר טופלו בעת יצירת הבקשה (ביטול/ביטול כרטיסייה).
 */
export async function recordManualRefundCompleted(input: { refundId: string; adminId: string; amountAgorot: unknown; refundedOn: unknown; reference: unknown; note?: unknown }) {
  const amount = requireAgorot(input.amountAgorot, "סכום ההחזר");
  const refundedOn = typeof input.refundedOn === "string" && ISO_DATE.test(input.refundedOn) ? input.refundedOn : null;
  if (!refundedOn) throw new FinanceError("יש להזין את מועד ביצוע ההחזר", "INVALID");
  const reference = typeof input.reference === "string" ? input.reference.trim() : "";
  if (reference.length < 3) throw new FinanceError("יש להזין אסמכתה להחזר (מזהה ההחזר ב-Grow)", "INVALID");
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 300) : null;

  return prisma.$transaction(async (tx) => {
    const refund = await tx.refund.findUnique({ where: { id: input.refundId }, include: { payment: true } });
    if (!refund) throw new FinanceError("ההחזר לא נמצא", "NOT_FOUND");
    await lockPaymentRow(tx, refund.paymentId);
    if (!MANUAL_REFUND_PROVIDERS.includes(refund.payment.provider)) throw new FinanceError("החזר זה מטופל מול הספק ולא ידנית", "INVALID");
    if (amount !== refund.amountAgorot) throw new FinanceError("סכום ההחזר שבוצע שונה מסכום הבקשה. יש לעדכן את הבקשה לפני התיעוד", "INVALID", { requestedAgorot: refund.amountAgorot });
    const { count } = await tx.refund.updateMany({ where: { id: refund.id, status: "PENDING" }, data: { status: "SUCCEEDED", providerRefundId: reference.slice(0, 120) } });
    if (count !== 1) throw new FinanceError("ההחזר כבר תועד", "CONFLICT");
    await tx.manualRefundRecord.create({ data: { refundId: refund.id, amountAgorot: amount, refundedOn, reference: reference.slice(0, 120), adminId: input.adminId, note } });
    if (refund.payment.appointmentId) {
      const all = await tx.refund.findMany({ where: { paymentId: refund.paymentId, status: "SUCCEEDED" } });
      if (all.reduce((n, r) => n + r.amountAgorot, 0) >= refund.payment.amountAgorot) {
        await tx.appointment.updateMany({ where: { id: refund.payment.appointmentId }, data: { paymentStatus: "REFUNDED" } });
      }
    }
    await writeAudit(tx, { action: "REFUND_MANUAL_COMPLETED", adminId: input.adminId, userId: refund.payment.userId, entityType: "Refund", entityId: refund.id, paymentId: refund.paymentId, outcome: "ok", reason: reference.slice(0, 120), after: { amountAgorot: amount, refundedOn } });
    return { refundId: refund.id, status: "SUCCEEDED" as const };
  });
}
