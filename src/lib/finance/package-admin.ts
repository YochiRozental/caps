import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { lockPaymentRow, lockUserBalances, isUniqueViolation } from "@/lib/payments/shared";
import { packageExpiry, packageMinutes } from "@/lib/payments/pricing";
import { getRegularPricing } from "@/lib/payments/pricing-db";
import { findActiveCard } from "@/lib/payments/catalog-db";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError, requireAgorot, requireClientKey, requireReason } from "@/lib/finance/errors";
import { refundableAgorot } from "@/lib/finance/refunds";
import { MANUAL_METHODS, MANUAL_PROVIDER } from "@/lib/finance/manual-payment";
import { CUSTOM_PRICING_MODE, customHoursError, customPriceError, refundHourlyAgorot } from "@/lib/payments/custom-package";
import type { AdminPriceResult } from "@/lib/payments/admin-pricing";

/**
 * פעולות מנהל על כרטיסיות (שעות): הארכת תוקף, העברת יתרה בין לקוחות, הפעלה ידנית אחרי תשלום במזומן/העברה,
 * מחשבון החזר לכרטיסייה שנוצלה חלקית, ביטול עם החזר, ותיעוד החזר שבוצע ידנית ב-Grow.
 * עקרונות: כל פעולה טרנזקציונית תחת נעילות היתרות/התשלום הקיימות, מתועדת ביומן הביקורת ובהיסטוריית הכרטיסייה,
 * ולעולם אינה יוצרת שעות חדשות, יתרה שלילית או עסקת Grow. ההחזר הכספי הוא הצעה למנהל בלבד; אין החזר אוטומטי.
 */

type Tx = Prisma.TransactionClient;

export { MANUAL_PROVIDER, MANUAL_METHODS };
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
 * הכרטיסייה שמופעלת: מקטלוג הכרטיסיות לפי מספר השעות, או מותאמת אישית (ממשק הניהול בלבד) עם השעות והמחיר שהמנהל קבע.
 * priceAgorot של מותאמת אישית הוא הסכום שנרשם
 */
async function resolvePackageOption(hours: unknown, workshop: boolean, custom: boolean, priceAgorot: number) {
  if (custom) {
    const error = customHoursError(hours) ?? customPriceError(priceAgorot);
    if (error) throw new FinanceError(error, "INVALID");
    return { hours: hours as number, priceAgorot };
  }
  const option = await findActiveCard(hours, workshop);
  if (!option) throw new FinanceError("כרטיסייה לא קיימת במחירון", "INVALID");
  return option;
}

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
  priced?: AdminPriceResult | null;
  /** כרטיסייה מותאמת אישית: hours ו-amountAgorot כפי שהמנהל קבע */
  custom?: boolean;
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
  const idempotencyKey = `manual-package:${input.userId}:${clientKey}`;
  const existing = await prisma.payment.findUnique({ where: { idempotencyKey }, include: { hoursPackage: true } });
  if (existing?.hoursPackage) return { paymentId: existing.id, packageId: existing.hoursPackage.id, replayed: true, listPriceAgorot: existing.amountAgorot + existing.adminDiscountAgorot };
  const option = await resolvePackageOption(input.hours, workshop, input.custom === true, amountAgorot);
  const regularHourly = workshop ? pricing.workshopHourlyAgorot : pricing.hourlyAgorot;

  // תמחור מנהל (מחיר ידני / הנחה): נשמר על התשלום כמו בהזמנה
  const priced = input.priced
    ? { adminPricingMode: input.priced.mode, adminListPriceAgorot: input.priced.listAgorot, adminDiscountAgorot: input.priced.discountAgorot, adminDiscountBp: input.priced.discountBp, adminPricedById: input.adminId }
    : input.custom
      ? { adminPricingMode: CUSTOM_PRICING_MODE, adminListPriceAgorot: amountAgorot, adminPricedById: input.adminId }
      : {};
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
          ...priced,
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
          regularHourlyAgorotAtPurchase: refundHourlyAgorot(regularHourly, amountAgorot, option.hours),
        },
      });
      const reason = `${input.method}${reference ? ` ${reference}` : ""} (${paidOn})`;
      await tx.packageAdjustment.create({ data: { packageId: pkg.id, kind: "MANUAL_ACTIVATION", adminId: input.adminId, reason } });
      await writeAudit(tx, { action: "PACKAGE_MANUAL_PURCHASE", adminId: input.adminId, userId: input.userId, entityType: "HoursPackage", entityId: pkg.id, paymentId: payment.id, outcome: "ok", reason, after: { hours: option.hours, workshop, amountAgorot, listPriceAgorot: option.priceAgorot, method: input.method as string, paidOn, ...(input.custom ? { custom: true } : {}) } });
      return { paymentId: payment.id, packageId: pkg.id, replayed: false, listPriceAgorot: option.priceAgorot };
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const again = await prisma.payment.findUniqueOrThrow({ where: { idempotencyKey }, include: { hoursPackage: true } });
    return { paymentId: again.id, packageId: again.hoursPackage!.id, replayed: true, listPriceAgorot: option.priceAgorot };
  }
}

// ───────────────────────────── תשלום דחוי: כסף וחוב של כרטיסייה ─────────────────────────────

/** כרטיסיית מתנה: בלי תשלום, במחיר 0, ולא התקבלה בהעברה. (במסד אסור Payment בסכום 0, ולכן אין לה רשומת תשלום) */
function isGiftPackage(pkg: { paymentId: string | null; pricePaidAgorot?: number; transferredFromPackageId?: string | null }): boolean {
  return !pkg.paymentId && pkg.pricePaidAgorot === 0 && pkg.transferredFromPackageId === null;
}

/** מה שולם בפועל על כרטיסייה ומאילו תשלומים: התשלום הישיר, או הסדרות החוב של תשלום דחוי */
async function packageMoney(db: Pick<Tx, "payment" | "debt">, pkg: { id: string; paymentId: string | null; pricePaidAgorot?: number; transferredFromPackageId?: string | null }) {
  if (pkg.paymentId) {
    const payment = await db.payment.findUniqueOrThrow({ where: { id: pkg.paymentId }, include: { refunds: true } });
    if (payment.status !== "SUCCEEDED") throw new FinanceError("התשלום על הכרטיסייה לא הושלם", "INVALID");
    return { paidAgorot: payment.amountAgorot, payments: [payment] };
  }
  const debt = await db.debt.findUnique({ where: { packageId: pkg.id }, include: { payments: { where: { status: "SUCCEEDED" }, include: { refunds: true }, orderBy: { createdAt: "asc" } } } });
  // כרטיסיית מתנה: לא שולם עליה דבר, ולכן ביטול אפשרי ואין מה להחזיר
  if (!debt && isGiftPackage(pkg)) return { paidAgorot: 0, payments: [] };
  if (!debt) throw new FinanceError("לכרטיסייה זו אין תשלום משויך (למשל התקבלה בהעברה). ההחזר מחושב על כרטיסיית המקור", "INVALID");
  return { paidAgorot: debt.paidAgorot, payments: debt.payments };
}

/** בקשות החזר ממתינות, מחולקות בין התשלומים (תשלום דחוי יכול להיות מוסדר בחלקים). מחזיר את מזהה הראשונה */
export async function createPackageRefunds(tx: Tx, pkg: { id: string; paymentId: string | null }, p: { amountAgorot: number; reason: string; idempotencyKey: string; adminId: string }): Promise<string> {
  const money = await packageMoney(tx, pkg);
  let left = p.amountAgorot;
  let first: string | null = null;
  for (const payment of money.payments) {
    const amountAgorot = Math.min(left, refundableAgorot(payment));
    if (amountAgorot <= 0) continue;
    const refund: { id: string } = await tx.refund.create({ data: { paymentId: payment.id, amountAgorot, status: "PENDING", reason: p.reason, idempotencyKey: first ? `${p.idempotencyKey}:${payment.id}` : p.idempotencyKey, createdById: p.adminId } });
    first ??= refund.id;
    left -= amountAgorot;
  }
  if (left > 0 || !first) throw new FinanceError("סכום ההחזר גדול מהסכום הניתן להחזר", "INVALID", { refundableAgorot: p.amountAgorot - left });
  return first;
}

/**
 * ביטול כרטיסייה בתשלום דחוי: הלקוח נשאר חייב על השעות שניצל בלבד (לא יותר ממחיר הכרטיסייה), והיתרה נמחלת בתיעוד.
 * קישור אשראי פתוח על החוב מבוטל (תשלום מאוחר בו יוחזר).
 */
export async function settleDeferredPackageDebt(tx: Tx, packageId: string, p: { usedValueAgorot: number; adminId: string; now: Date }) {
  const found = await tx.debt.findUnique({ where: { packageId }, select: { id: true } });
  if (!found) return;
  await tx.$queryRaw`SELECT id FROM "Debt" WHERE id = ${found.id} FOR UPDATE`;
  const debt = await tx.debt.findUniqueOrThrow({ where: { id: found.id } });
  if (debt.status !== "OPEN" && debt.status !== "IN_REVIEW") return;
  await tx.payment.updateMany({ where: { debtId: debt.id, status: "PENDING" }, data: { status: "CANCELLED" } });
  const owed = Math.min(debt.amountAgorot, p.usedValueAgorot);
  const waive = debt.amountAgorot - debt.waivedAgorot - Math.max(owed, debt.paidAgorot);
  if (waive <= 0) return;
  const waivedAgorot = debt.waivedAgorot + waive;
  const closes = debt.paidAgorot + waivedAgorot === debt.amountAgorot;
  await tx.debtSettlement.create({ data: { debtId: debt.id, kind: "WAIVER", amountAgorot: waive, reason: "package_cancelled", createdById: p.adminId, idempotencyKey: `debt-package-cancel:${debt.id}` } });
  await tx.debt.update({ where: { id: debt.id }, data: { waivedAgorot, ...(closes ? { status: "WAIVED", resolvedAt: p.now, resolvedById: p.adminId } : {}) } });
}

/** הפעלת כרטיסייה בתשלום דחוי: פעילה מיד, בלי תשלום, עם חוב פתוח. אידמפוטנטי לפי clientKey */
export async function activateDeferredPackage(input: { userId: string; adminId: string; hours: unknown; workshop?: unknown; amountAgorot: number; clientKey: unknown; now?: Date; custom?: boolean }) {
  const clientKey = requireClientKey(input.clientKey);
  const amountAgorot = requireAgorot(input.amountAgorot);
  const now = input.now ?? new Date();
  const workshop = input.workshop === true;
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { role: true, status: true } });
  if (!user || user.role !== "CLIENT") throw new FinanceError("הלקוח לא נמצא", "NOT_FOUND");
  if (user.status !== "APPROVED") throw new FinanceError("תשלום דחוי אפשרי רק ללקוח מאושר", "INVALID");
  const pricing = await getRegularPricing();
  const marker = `deferred-package:${input.userId}:${clientKey}`;
  const done = await prisma.auditLog.findFirst({ where: { action: "PACKAGE_DEFERRED_PURCHASE", userId: input.userId, reason: marker } });
  if (done?.entityId) return { packageId: done.entityId, replayed: true };
  const option = await resolvePackageOption(input.hours, workshop, input.custom === true, amountAgorot);

  return prisma.$transaction(async (tx) => {
    await lockUserBalances(tx, input.userId);
    const replay = await tx.auditLog.findFirst({ where: { action: "PACKAGE_DEFERRED_PURCHASE", userId: input.userId, reason: marker } });
    if (replay?.entityId) return { packageId: replay.entityId, replayed: true };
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
        regularHourlyAgorotAtPurchase: refundHourlyAgorot(workshop ? pricing.workshopHourlyAgorot : pricing.hourlyAgorot, amountAgorot, option.hours),
      },
    });
    await tx.debt.create({ data: { userId: input.userId, packageId: pkg.id, kind: "PACKAGE_PURCHASE", amountAgorot, reason: "כרטיסייה בתשלום דחוי", createdById: input.adminId } });
    await tx.packageAdjustment.create({ data: { packageId: pkg.id, kind: "MANUAL_ACTIVATION", adminId: input.adminId, reason: "תשלום דחוי: טרם שולם" } });
    await writeAudit(tx, { action: "PACKAGE_DEFERRED_PURCHASE", adminId: input.adminId, userId: input.userId, entityType: "HoursPackage", entityId: pkg.id, outcome: "ok", reason: marker, after: { hours: option.hours, workshop, amountAgorot, listPriceAgorot: option.priceAgorot, ...(input.custom ? { custom: true } : {}) } });
    return { packageId: pkg.id, replayed: false };
  });
}

/**
 * כרטיסיית מתנה (מותאמת אישית במחיר 0): פעילה מיד, בלי תשלום ובלי חוב. מתנהגת ככל כרטיסייה (יתרה, מימוש, ביטולים).
 * אידמפוטנטי לפי clientKey
 */
export async function grantGiftPackage(input: { userId: string; adminId: string; hours: unknown; workshop?: unknown; clientKey: unknown; now?: Date }) {
  const clientKey = requireClientKey(input.clientKey);
  const now = input.now ?? new Date();
  const workshop = input.workshop === true;
  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { role: true, status: true } });
  if (!user || user.role !== "CLIENT") throw new FinanceError("הלקוח לא נמצא", "NOT_FOUND");
  if (user.status !== "APPROVED") throw new FinanceError("הענקת שעות אפשרית רק ללקוח מאושר", "INVALID");
  const pricing = await getRegularPricing();
  const { hours } = await resolvePackageOption(input.hours, workshop, true, 0);

  const marker = `gift-package:${input.userId}:${clientKey}`;
  return prisma.$transaction(async (tx) => {
    await lockUserBalances(tx, input.userId);
    const replay = await tx.auditLog.findFirst({ where: { action: "PACKAGE_GIFT_GRANTED", userId: input.userId, reason: marker } });
    if (replay?.entityId) return { packageId: replay.entityId, replayed: true };
    const pkg = await tx.hoursPackage.create({
      data: {
        userId: input.userId,
        hours,
        workshop,
        pricePaidAgorot: 0,
        minutesTotal: packageMinutes(hours),
        minutesRemaining: packageMinutes(hours),
        purchasedAt: now,
        expiresAt: packageExpiry(now),
        regularHourlyAgorotAtPurchase: workshop ? pricing.workshopHourlyAgorot : pricing.hourlyAgorot,
      },
    });
    await tx.packageAdjustment.create({ data: { packageId: pkg.id, kind: "MANUAL_ACTIVATION", adminId: input.adminId, reason: "שעות במתנה" } });
    await writeAudit(tx, { action: "PACKAGE_GIFT_GRANTED", adminId: input.adminId, userId: input.userId, entityType: "HoursPackage", entityId: pkg.id, outcome: "ok", reason: marker, after: { hours, workshop, amountAgorot: 0 } });
    return { packageId: pkg.id, replayed: false };
  });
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
export async function quotePackageRefund(input: { packageId: string; verifiedHourlyAgorot?: unknown }, db: Pick<Tx, "hoursPackage" | "packageAdjustment" | "payment" | "debt"> = prisma): Promise<PackageRefundQuote> {
  const pkg = await db.hoursPackage.findUnique({ where: { id: input.packageId } });
  if (!pkg) throw new FinanceError("הכרטיסייה לא נמצאה", "NOT_FOUND");
  const money = await packageMoney(db, pkg);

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
  const previousRefundsAgorot = money.payments.flatMap((p) => p.refunds).filter((r) => r.status !== "FAILED").reduce((n, r) => n + r.amountAgorot, 0);
  const refundable = money.payments.reduce((n, p) => n + refundableAgorot(p), 0);
  const suggested = Math.min(refundable, Math.max(0, money.paidAgorot - usedValueAgorot - previousRefundsAgorot));
  return {
    packageId: pkg.id,
    paidAgorot: money.paidAgorot,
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
      refundId = await createPackageRefunds(tx, pkg, { amountAgorot: refundAgorot, reason: `package_cancel_admin:${pkg.id}`, idempotencyKey: `pkg-cancel-admin:${pkg.id}:${clientKey}`, adminId: input.adminId });
    }
    await settleDeferredPackageDebt(tx, pkg.id, { usedValueAgorot: quote.usedValueAgorot, adminId: input.adminId, now });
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
