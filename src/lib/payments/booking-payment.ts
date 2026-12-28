import { assertNotAboveShown } from "@/lib/payments/shown-amount";
import { msg } from "@/lib/booking-messages";
import { MANUAL_PROVIDER, manualPaymentFields, parseManualReceipt } from "@/lib/finance/manual-payment";
import { debtPaymentRequest, finalizeDebtPayment, type DebtFinalizeResult } from "@/lib/payments/debt-payment";
import { prisma } from "@/lib/prisma";
import { isRetroactive } from "@/lib/retroactive";
import { BookingError, blockingAppointmentWhere, createBookingHold, lockRoomZone } from "@/lib/booking";
import { CONFLICTING_ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { sendOpsAlertOnce } from "@/lib/payments/ops-alerts";
import { freeForBooking, loadBenefits, markPromotionUsed, releaseAppointmentReservations, releaseStaleAppointmentReservation, reservePromotion } from "@/lib/payments/trial-reservation";
import { balanceMinutesFor, isWorkshopRoom, regularPriceAgorot, splitBookingPrice } from "@/lib/payments/pricing";
import { bestDiscount, NO_DISCOUNT, type AppliedDiscount } from "@/lib/payments/promotions";
import { listPromotions } from "@/lib/payments/promotions-db";
import { getRegularPricing, hourlyAgorotFor } from "@/lib/payments/pricing-db";
import { isAutoRefundEligible } from "@/lib/payments/policy";
import { createLateCancellationDebt } from "@/lib/finance/policy-debts";
import { assertAdminBookingPaymentAllowed, assertOnlineBookingPaymentAllowed } from "@/lib/payments/online-scope";
import type { PaymentProvider } from "@/lib/payments/provider";
import { providerFor } from "@/lib/payments/provider-for";
import { assertBookable } from "@/lib/opening-hours-db";
import type { BookingSource, Payment, RoomKey } from "@/generated/prisma/client";
import {
  PaymentFlowError,
  audit,
  environmentOf,
  isUniqueViolation,
  lockAppointmentRow,
  lockPaymentRow,
  lockUserBalances,
  lockUserRow,
  type Tx,
} from "@/lib/payments/shared";
import { consumeBalance, loadUsableBalances, restoreAppointmentBalance, toPackageBalance } from "@/lib/payments/balances";
import { finalizePackagePayment, type PackageFinalizeResult } from "@/lib/payments/packages";
import { finalizeShiftPayment, type ShiftFinalizeResult } from "@/lib/shifts/purchase";
import { maxPaymentsForAmount } from "@/lib/payments/installments";
import { waiveOpenDebtForAppointment } from "@/lib/payments/debts";
import { AdminPricingError, computeAdminPrice, type AdminPriceResult, type AdminPricingInput } from "@/lib/payments/admin-pricing";
import { writeAudit } from "@/lib/finance/audit";

export { PaymentFlowError } from "@/lib/payments/shared";
export type { FlowErrorCode } from "@/lib/payments/shared";

/**
 * תשלום על הזמנה (שלבים C+D). מקור האמת לתשלומים, להזמנות וליתרות הוא PostgreSQL בלבד.
 *
 * סדר נעילות עקבי בכל טרנזקציה (מונע deadlock): 1) advisory lock של אזור החדר, 2) שורת ההזמנה (FOR UPDATE),
 * 3) שורת התשלום, 4) יתרות הלקוח (חבילות ואז זיכויים). קריאות לספק החיצוני מתבצעות מחוץ לטרנזקציות.
 *
 * הזמנה מאושרת אך ורק בתוך טרנזקציה אחת שכוללת: אימות שההחזקה בתוקף, בדיקת התנגשות, ניכוי הדקות מהיתרה,
 * ועדכון ההזמנה. ניכוי דקות מעולם לא מתבצע בעת יצירת ההחזקה או לפני שהתשלום בכסף (אם יש) אומת בצד השרת.
 */

function durationOf(appt: { startTime: Date; endTime: Date }): number {
  return (appt.endTime.getTime() - appt.startTime.getTime()) / 60_000;
}

/** דקות יתרה שהזמנה מנכה: קפסולה 1+2 מנכה כפול (שעת שכירות = שעתיים מהכרטיסייה), כמו המחיר הכפול בכסף */
function balanceMinutesOf(appt: { startTime: Date; endTime: Date; room: { key: string } }): number {
  return balanceMinutesFor(appt.room.key, durationOf(appt));
}

const DESCRIPTION_DATE = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric" });
const DESCRIPTION_TIME = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * תיאור העסקה שמוצג ב-Grow (שם המוצר): חדר, תאריך ושעות בשעון ישראל. בלי שם לקוח, טלפון או מזהים פנימיים.
 * אין בו מידע שמשפיע על הסכום או על הזיהוי (הם נקבעים בשרת לפי ה-idempotencyKey).
 */
export function bookingPaymentDescription(appt: { startTime: Date; endTime: Date; room: { key: string } }): string {
  const label = (ROOM_LABELS as Record<string, string>)[appt.room.key]?.replace(/\s*\(.*\)\s*$/, "") ?? "חדר";
  return `הזמנת ${label}, ${DESCRIPTION_DATE.format(appt.startTime)} ${DESCRIPTION_TIME.format(appt.startTime)}-${DESCRIPTION_TIME.format(appt.endTime)}`;
}

function priceFor(appt: { startTime: Date; endTime: Date }, hourlyAgorot: number): number {
  try {
    // המחיר מחושב בשרת מתוך זמני ההזמנה השמורים ומחיר השעה הנוכחי מהמסד. סכום מהלקוח אינו נקלט בשום מקום
    return regularPriceAgorot(durationOf(appt), hourlyAgorot);
  } catch {
    throw new PaymentFlowError(msg("PRICING_UNAVAILABLE"), "INVALID");
  }
}

/**
 * מחיר המחירון של הזמנה: זה שנשמר בעת יצירתה, כך ששינוי מחיר (ברירת מחדל או פרטני לחדר) אינו משנה הזמנה קיימת או
 * תשלום בתהליך. ללא מחיר שמור (הזמנה ישנה): המחיר הנוכחי של החדר
 */
async function listPriceOf(appt: { startTime: Date; endTime: Date; agreedListPriceAgorot?: number | null; room: { key: string } }): Promise<number> {
  return appt.agreedListPriceAgorot ?? priceFor(appt, hourlyAgorotFor(await getRegularPricing(), appt.room.key));
}

function assertActiveHold(appt: { status: string; holdExpiresAt: Date | null }, now: Date) {
  if (appt.status !== "PENDING_PAYMENT") {
    throw new PaymentFlowError(msg("BOOKING_NOT_PENDING"), "CONFLICT");
  }
  if (!appt.holdExpiresAt || appt.holdExpiresAt.getTime() <= now.getTime()) {
    throw new PaymentFlowError(msg("HOLD_EXPIRED"), "EXPIRED");
  }
}

/** רשת ביטחון: החזקה פעילה חוסמת מתחרים, ולכן לא צפויה התנגשות; בודקים בכל זאת לפני אישור */
async function hasBlockingConflict(
  tx: Tx,
  appt: { id: string; startTime: Date; endTime: Date },
  roomKey: RoomKey,
  now: Date
) {
  const count = await tx.appointment.count({
    where: {
      ...blockingAppointmentWhere(now),
      id: { not: appt.id },
      room: { key: { in: CONFLICTING_ROOM_KEYS[roomKey] } },
      startTime: { lt: appt.endTime },
      endTime: { gt: appt.startTime },
    },
  });
  return count > 0;
}

/** האם יתרת השעות מכסה מועד שעדיין אין לו החזקה (לטלפון: לפני שמציעים להחליף שמירה קיימת) */
export async function balanceCoversSlot(userId: string, slot: { roomKey: RoomKey; startTime: Date; endTime: Date }, now: Date = new Date()) {
  const sources = await loadUsableBalances(prisma, userId, now, isWorkshopRoom(slot.roomKey));
  const available = sources.reduce((n, s) => n + s.minutesRemaining, 0);
  return available >= balanceMinutesFor(slot.roomKey, durationOf(slot));
}

/** החזקה רטרואקטיבית שמנהל פתח מושלמת רק ע"י מנהל: לקוח (אתר או טלפון) אינו יכול לאשר או לשלם הזמנה שמועדה עבר */
function assertNotRetroactiveForCustomer(appt: { source: string; startTime: Date; createdAt: Date }) {
  if (isRetroactive(appt)) throw new PaymentFlowError(msg("PAST_TIME"), "FORBIDDEN");
}

// ───────────────────────────── יצירת החזקה ─────────────────────────────

export async function holdRoom(params: {
  userId: string;
  roomKey: RoomKey;
  startTime: Date;
  endTime: Date;
  notes?: string;
  source?: BookingSource;
  now?: Date;
  allowPast?: boolean;
}) {
  return createBookingHold(params);
}

// ───────────────────────────── תכנון תשלום (יתרה + כסף) ─────────────────────────────

export interface BookingPlan {
  durationMinutes: number;
  /** דקות שיינוכו מיתרות (חבילות וזיכויים) באישור */
  packageMinutes: number;
  /** מחיר ההזמנה המלא לפי מחיר החדר (חדר סדנאות במחיר נפרד), לפני יתרה והנחה, באגורות */
  fullPriceAgorot: number;
  /** מה שנשאר לתשלום בכסף בפועל (אחרי הנחה, אם חלה), באגורות */
  cashAgorot: number;
  /** אותו חלק בכסף לפני הנחה, באגורות (= cashAgorot + discountAgorot) */
  baseCashAgorot: number;
  /** הנחת מבצע שכבר נכללת ב-cashAgorot (0 = לא חלה), ושם ההנחה להצגה */
  discountAgorot: number;
  discountLabel: string | null;
  fullyCoveredByBalance: boolean;
  /** תמחור מנהל להזמנה ידנית (מחיר ידני/הנחה באחוזים), רק בתשלום מלא בכסף. null = מחיר רגיל. כשקיים: אין הנחת מבצע */
  adminPricing: AdminPriceResult | null;
}

/** תצוגה בלבד (הצעת מחיר): לא נועל ולא שומר כלום. ההכרעה הסופית, הנעולה, היא ב-ensurePendingPayment */
async function previewDiscount(userId: string, appointmentId: string, baseCashAgorot: number, packageMinutesUsed: number, now: Date): Promise<AppliedDiscount> {
  if (packageMinutesUsed > 0 || baseCashAgorot <= 0) return NO_DISCOUNT;
  await releaseStaleAppointmentReservation(userId);
  return discountForUser(prisma, userId, appointmentId, baseCashAgorot, now);
}

/** המבצע המשתלם ביותר להזמנה, לפי מה שעוד נשאר ללקוח לממש (היכרות, או מימוש חד-פעמי של מבצע) */
async function discountForUser(db: Tx | typeof prisma, userId: string, appointmentId: string, baseCashAgorot: number, now: Date): Promise<AppliedDiscount> {
  const benefits = await loadBenefits(userId, db);
  if (!benefits) return NO_DISCOUNT;
  return bestDiscount(await listPromotions({ activeOnly: true, now, db }), { booking: true }, baseCashAgorot, (p) =>
    freeForBooking(p.usageLimit === "INTRO" ? benefits.intro : benefits.promotions.get(p.id), appointmentId)
  );
}

async function planFor(
  appt: { id: string; startTime: Date; endTime: Date; agreedListPriceAgorot: number | null; room: { key: string } },
  userId: string,
  now: Date,
  useBalance: boolean,
  adminPricing?: AdminPricingInput
): Promise<BookingPlan> {
  const durationMinutes = durationOf(appt);
  // היתרה נמדדת ב"דקות חדר רגיל": ב-1+2 כל דקה מנכה 2, והשלמה בכסף לפי מחיר חדר רגיל לדקת יתרה (= מחיר כפול לדקת 1+2)
  const balanceMinutes = balanceMinutesOf(appt);
  const fullPrice = await listPriceOf(appt);
  const unitHourlyAgorot = (fullPrice * 60) / balanceMinutes;
  if (!useBalance) {
    const discount = await previewDiscount(userId, appt.id, fullPrice, 0, now);
    return applyAdminPricing(
      { durationMinutes, fullPriceAgorot: fullPrice, packageMinutes: 0, baseCashAgorot: fullPrice, discountAgorot: discount.discountAgorot, discountLabel: discount.discountLabel, cashAgorot: fullPrice - discount.discountAgorot, fullyCoveredByBalance: false, adminPricing: null },
      adminPricing
    );
  }
  // יתרות חדר סדנאות מנוצלות רק בחדר סדנאות, ויתרות רגילות רק בחדרים הרגילים
  const sources = await loadUsableBalances(prisma, userId, now, isWorkshopRoom(appt.room.key));
  const split = splitBookingPrice(balanceMinutes, sources.map(toPackageBalance), now, unitHourlyAgorot);
  const discount = await previewDiscount(userId, appt.id, split.regularPriceAgorot, split.packageMinutes, now);
  return applyAdminPricing(
    {
      durationMinutes,
      fullPriceAgorot: fullPrice,
      packageMinutes: split.packageMinutes,
      baseCashAgorot: split.regularPriceAgorot,
      discountAgorot: discount.discountAgorot,
      discountLabel: discount.discountLabel,
      cashAgorot: split.regularPriceAgorot - discount.discountAgorot,
      fullyCoveredByBalance: split.regularMinutes === 0,
      adminPricing: null,
    },
    adminPricing
  );
}

/**
 * תמחור מנהל להזמנה הזו בלבד: מחליף את המחיר בכסף (ואת הנחת ההזמנה הראשונה, כדי שלא יהיו שתי הנחות) רק בתשלום מלא בכסף,
 * כלומר כשאין ניצול יתרה. כללי ניצול הכרטיסיות אינם משתנים: בשילוב עם יתרה התמחור נדחה במפורש, לא מתעלמים ממנו בשקט.
 */
function applyAdminPricing(plan: BookingPlan, input?: AdminPricingInput): BookingPlan {
  if (!input || input.mode === "REGULAR") return plan;
  if (plan.packageMinutes > 0) {
    throw new PaymentFlowError("תמחור ידני זמין רק בתשלום מלא באשראי, בלי ניצול יתרה", "INVALID");
  }
  let result: AdminPriceResult | null;
  try {
    result = computeAdminPrice(plan.fullPriceAgorot, input);
  } catch (err) {
    if (err instanceof AdminPricingError) throw new PaymentFlowError(err.message, "INVALID");
    throw err;
  }
  if (!result) return plan;
  return { ...plan, baseCashAgorot: result.finalAgorot, discountAgorot: 0, discountLabel: null, cashAgorot: result.finalAgorot, adminPricing: result };
}

/** הצעת מחיר להחזקה: כמה יינוכה מהיתרה וכמה ישולם בכסף. קריאה בלבד, אינה שומרת ואינה מנכה כלום */
export async function quoteHold(params: { appointmentId: string; userId: string; useBalance?: boolean; now?: Date }) {
  const { appointmentId, userId, useBalance = true, now = new Date() } = params;
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, include: { room: true } });
  if (!appt || appt.userId !== userId) throw new PaymentFlowError(msg("BOOKING_NOT_FOUND"), "NOT_FOUND");
  assertActiveHold(appt, now);
  return { ...(await planFor(appt, userId, now, useBalance)), holdExpiresAt: appt.holdExpiresAt! };
}

// ───────────────────────────── התחלת תשלום בכסף ─────────────────────────────

export interface StartedPayment {
  paymentId: string;
  providerPaymentId: string;
  checkoutUrl?: string;
  /** החלק בכסף, באגורות */
  amountAgorot: number;
  /** החלק שיינוכה מהיתרה באישור */
  packageMinutes: number;
  holdExpiresAt: Date;
}

/**
 * פותח (או ממשיך) בקשת תשלום להחזקה. אם ללקוח יש יתרה, רק ההפרש נגבה בכסף והדקות מיתרה יינוכו באישור.
 * אידמפוטנטי: לחיצה כפולה/רענון מחזירים את אותו תשלום ממתין. אם היתרה השתנתה מאז שנפתח התשלום הממתין,
 * התשלום הישן מבוטל אצל הספק ונפתח חדש בסכום המעודכן.
 * הבטחה ברמת המסד: אינדקס ייחודי חלקי מאפשר לכל היותר תשלום הזמנה ממתין אחד להזמנה.
 */
export async function startBookingPayment(params: {
  appointmentId: string;
  userId: string;
  provider: PaymentProvider;
  now?: Date;
  useBalance?: boolean;
  /**
   * תמחור מנהל (הזמנה ידנית בלבד; הנתיב של הלקוח לא מעביר). הסכום הסופי מחושב כאן בשרת מהמחיר הרגיל. expectedFinalAgorot הוא
   * הסכום שהמנהל ראה בממשק: אם הוא שונה ממה שהשרת מחשב עכשיו, לא נפתח תשלום (מונע חיוב בסכום שלא אושר)
   */
  adminPricing?: { adminId: string; input: AdminPricingInput; expectedFinalAgorot?: number };
  /** הסכום שהלקוח ראה לפני שאישר. אם הסכום לחיוב גבוה ממנו, לא נפתחת בקשת תשלום אצל הספק */
  expectedAmountAgorot?: number;
}): Promise<StartedPayment> {
  const { appointmentId, userId, provider, now = new Date(), useBalance = true, adminPricing, expectedAmountAgorot } = params;

  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, include: { room: true } });
  // מסתירים קיום הזמנה של אחרים
  if (!appt || appt.userId !== userId) throw new PaymentFlowError(msg("BOOKING_NOT_FOUND"), "NOT_FOUND");
  assertActiveHold(appt, now);
  // היקף ההשקה: אין תשלום מקוון בכסף על הזמנה (ראו online-scope.ts)
  // הזמנה ידנית של מנהל מוגנת בדגל נפרד משל הלקוחות: פתיחת אחד אינה פותחת את השני
  if (adminPricing) assertAdminBookingPaymentAllowed(provider);
  else {
    assertOnlineBookingPaymentAllowed(provider);
    assertNotRetroactiveForCustomer(appt);
  }
  // שעות הפעילות והמסלול נבדקים שוב לפני תשלום: ייתכן שהשתנו בזמן ההחזקה (מנהל פטור, כמו ביצירה)
  await assertBookable(appt.startTime, appt.endTime, appt.source, appt.userId);

  const plan = await planFor(appt, userId, now, useBalance, adminPricing?.input);
  if (plan.fullyCoveredByBalance) {
    throw new PaymentFlowError(msg("BALANCE_COVERS_ORDER"), "INVALID");
  }
  if (plan.adminPricing && adminPricing?.expectedFinalAgorot !== undefined && adminPricing.expectedFinalAgorot !== plan.cashAgorot) {
    throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
  }

  let payment: Payment | undefined;
  for (let attempt = 0; attempt < 3 && !payment; attempt++) {
    const found = await ensurePendingPayment({ appointmentId, userId, plan, provider, now, adminId: adminPricing?.adminId });
    if (!found.stale) {
      payment = found.payment;
    } else {
      await retireStalePayment(found.stale, provider, now);
    }
  }
  if (!payment) throw new PaymentFlowError(msg("PAYMENT_START_FAILED"), "CONFLICT");
  // נבדק מול התשלום עצמו (אחרי ההכרעה הנעולה על ההנחה ועל היתרה): הלקוח רואה את הסכום המעודכן ומאשר שוב
  assertNotAboveShown(payment.amountAgorot, expectedAmountAgorot);

  // הקריאה לספק אידמפוטנטית לפי אותו מפתח: אם נפלנו לפני שמירת המזהה, ניסיון חוזר ימשיך מאותה נקודה
  const request = await provider.createPaymentRequest({
    amountAgorot: payment.amountAgorot,
    currency: "ILS",
    description: bookingPaymentDescription(appt),
    idempotencyKey: payment.idempotencyKey,
    customerRef: userId,
    metadata: { appointmentId },
  });
  if (!payment.providerPaymentId) {
    await prisma.payment.updateMany({
      where: { id: payment.id, providerPaymentId: null },
      data: { providerPaymentId: request.providerPaymentId },
    });
    await audit(payment.id, "create", "ok");
  }

  return {
    paymentId: payment.id,
    providerPaymentId: request.providerPaymentId,
    checkoutUrl: request.checkoutUrl,
    amountAgorot: payment.amountAgorot,
    packageMinutes: payment.packageMinutes,
    holdExpiresAt: appt.holdExpiresAt!,
  };
}

/**
 * הכרעה סופית ונעולה על הנחת המבצע, בתוך הטרנזקציה שיוצרת את התשלום (לפני חיוב הספק). זו הנקודה היחידה
 * שבה ההטבה בפועל "נשמרת" (reserved) למשתמש, כדי למנוע ניצול כפול דרך שתי הזמנות מקבילות (עדיפות נעילות: שורת
 * ההזמנה כבר ננעלה ע"י הקורא; כאן ננעלת שורת המשתמש, תמיד לפני יצירת שורת התשלום, כדי לשמור על סדר נעילות עקבי).
 * לא משנה דבר אם כבר שמור מקום לאותה הזמנה בדיוק (אידמפוטנטי: ניסיון חוזר/רענון לא "מאבד" את ההנחה).
 */
async function reserveDiscount(tx: Tx, userId: string, appointmentId: string, baseCashAgorot: number, packageMinutesUsed: number, now: Date): Promise<AppliedDiscount> {
  if (packageMinutesUsed > 0 || baseCashAgorot <= 0) return NO_DISCOUNT;
  await lockUserRow(tx, userId);
  // הטבה ששמורה להזמנה שההחזקה שלה פגה משתחררת כאן, תחת נעילת המשתמש, בלי להמתין ל-cron
  await releaseStaleAppointmentReservation(userId, new Date(), tx);
  const discount = await discountForUser(tx, userId, appointmentId, baseCashAgorot, now);
  if (discount.discountOnce) await tx.user.update({ where: { id: userId }, data: { trialDiscountReservedAppointmentId: appointmentId } });
  if (discount.discountPromoOnce) await reservePromotion(tx, userId, discount.promotionId!, { reservedAppointmentId: appointmentId });
  return discount;
}

/** משחרר "מקום" שמור בהטבה כשההזמנה שהחזיקה אותו לא תסתיים באישור (תשלום נכשל/בוטל, איחור, שינוי יתרה) */
async function releaseTrialDiscountReservation(userId: string, appointmentId: string) {
  await releaseAppointmentReservations(userId, [appointmentId]);
}

async function releaseTrialDiscountReservationTx(tx: Tx, userId: string, appointmentId: string) {
  await lockUserRow(tx, userId);
  await releaseAppointmentReservations(userId, [appointmentId], tx);
}

/** מקבעת את ההטבה כמנוצלת לצמיתות. קוראת רק מתוך אישור הזמנה בפועל (CONFIRMED) עם הנחה שבאמת נכללה בתשלום */
async function markTrialDiscountUsedTx(tx: Tx, userId: string) {
  await lockUserRow(tx, userId);
  await tx.user.updateMany({
    where: { id: userId, trialDiscountUsedAt: null },
    data: { trialDiscountUsedAt: new Date(), trialDiscountReservedAppointmentId: null },
  });
}

async function ensurePendingPayment(params: {
  appointmentId: string;
  userId: string;
  plan: BookingPlan;
  provider: PaymentProvider;
  now: Date;
  adminId?: string;
}): Promise<{ payment: Payment; stale?: undefined } | { stale: Payment; payment?: undefined }> {
  const { appointmentId, userId, plan, provider, now, adminId } = params;
  const samePlan = (p: Payment) =>
    p.packageMinutes === plan.packageMinutes &&
    p.amountAgorot === plan.cashAgorot &&
    (p.adminPricingMode ?? null) === (plan.adminPricing?.mode ?? null) &&
    p.adminDiscountAgorot === (plan.adminPricing?.discountAgorot ?? 0);
  const classify = (p: Payment) => (samePlan(p) ? { payment: p } : { stale: p });

  try {
    return await prisma.$transaction(async (tx) => {
      await lockAppointmentRow(tx, appointmentId);
      const fresh = await tx.appointment.findUnique({ where: { id: appointmentId } });
      if (!fresh) throw new PaymentFlowError(msg("BOOKING_NOT_FOUND"), "NOT_FOUND");
      assertActiveHold(fresh, now);

      const pending = await tx.payment.findFirst({ where: { appointmentId, purpose: "BOOKING", status: "PENDING" } });
      if (pending) return classify(pending);

      // ההכרעה הסופית על ההנחה נעשית כאן, תחת נעילה, ולא לפי plan.cashAgorot שהוצע מראש (מונע מרוץ בין שתי
      // הזמנות מקבילות של אותו משתמש: רק הראשונה שמגיעה לכאן תקבל את ההטבה)
      // תמחור מנהל מחליף את הנחת ההזמנה הראשונה (בלי לשמור או לנצל אותה): אף פעם לא שתי הנחות על אותה הזמנה
      const priced = plan.adminPricing;
      if (priced && !adminId) throw new PaymentFlowError(msg("ADMIN_ONLY"), "FORBIDDEN");
      const discount = priced ? NO_DISCOUNT : await reserveDiscount(tx, userId, appointmentId, plan.baseCashAgorot, plan.packageMinutes, now);
      const amountAgorot = priced ? priced.finalAgorot : plan.baseCashAgorot - discount.discountAgorot;

      const previousAttempts = await tx.payment.count({ where: { appointmentId, purpose: "BOOKING" } });
      const created = await tx.payment.create({
        data: {
          userId,
          appointmentId,
          purpose: "BOOKING",
          amountAgorot,
          ...discount,
          packageMinutes: plan.packageMinutes,
          status: "PENDING",
          environment: environmentOf(provider),
          provider: provider.name,
          // מפתח דטרמיניסטי לניסיון: שני ניסיונות מקבילים מתנגשים על אותו מפתח ואחד מהם מקבל את הקיים
          idempotencyKey: `booking:${appointmentId}:${previousAttempts + 1}`,
          ...(priced
            ? {
                adminPricingMode: priced.mode,
                adminListPriceAgorot: priced.listAgorot,
                adminDiscountAgorot: priced.discountAgorot,
                adminDiscountBp: priced.discountBp,
                adminPricedById: adminId,
              }
            : {}),
        },
      });
      if (priced) {
        // תיעוד בלתי ניתן לשינוי: מי שינה את המחיר, מהו המחיר המקורי, הסופי וההנחה (באותה טרנזקציה של יצירת התשלום)
        await writeAudit(tx, {
          action: "booking_admin_price",
          adminId,
          userId,
          entityType: "Appointment",
          entityId: appointmentId,
          paymentId: created.id,
          outcome: "ok",
          before: { listPriceAgorot: priced.listAgorot },
          after: { mode: priced.mode, finalAgorot: priced.finalAgorot, discountAgorot: priced.discountAgorot, discountBp: priced.discountBp },
        });
      }
      return { payment: created };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const existing = await prisma.payment.findFirst({ where: { appointmentId, purpose: "BOOKING", status: "PENDING" } });
      if (existing) return classify(existing);
    }
    throw err;
  }
}

/** מבטל תשלום ממתין שהתוכנית שלו התיישנה (היתרה השתנתה). אם הספק כבר גבה, מסיים אותו כרגיל ומדווח התנגשות */
async function retireStalePayment(stale: Payment, channelProvider: PaymentProvider, now: Date) {
  const provider = await providerFor(prisma, stale.provider, channelProvider);
  try {
    if (stale.providerPaymentId) await provider.cancelPayment(stale.providerPaymentId);
    await prisma.payment.updateMany({ where: { id: stale.id, status: "PENDING" }, data: { status: "CANCELLED" } });
    if (stale.discountAgorot > 0 && stale.appointmentId) {
      await releaseTrialDiscountReservation(stale.userId, stale.appointmentId);
    }
    await audit(stale.id, "cancel", "ok", "stale_plan");
  } catch {
    await audit(stale.id, "cancel", "error", "cancel_rejected");
    try {
      await finalizeBookingPayment({ paymentId: stale.id, provider, now });
    } catch (err) {
      console.error("[payments] finalize after failed retire", err instanceof Error ? err.name : "unknown");
    }
    throw new PaymentFlowError(msg("PAYMENT_IN_PROGRESS"), "CONFLICT");
  }
}

// ───────────────────────────── אישור מיתרה בלבד ─────────────────────────────

export interface BalanceConfirmResult {
  outcome: "CONFIRMED" | "ALREADY_CONFIRMED";
  appointmentId: string;
  minutes: number;
}

/**
 * מאשר הזמנה שמכוסה במלואה מיתרת חבילות/זיכויים, בלי תשלום בכסף. ההחזקה (10 דקות) נדרשת גם כאן.
 * הניכוי והאישור באותה טרנזקציה: אם ההחזקה פגה או שהיתרה אינה מספיקה לא מנוכה דבר ולא מאושרת ההזמנה.
 * שתי הזמנות מקבילות על אותה יתרה מסודרות בטור ע"י נעילת יתרות הלקוח; השנייה נכשלת בלי ניכוי חלקי.
 */
export async function confirmBookingFromBalance(params: {
  appointmentId: string;
  userId: string;
  provider: PaymentProvider;
  now?: Date;
  /** רק נתיב המנהל (אחרי אימות מנהל מול המסד) מעביר true */
  byAdmin?: boolean;
}): Promise<BalanceConfirmResult> {
  const { appointmentId, userId, provider, now = new Date(), byAdmin = false } = params;
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, include: { room: true } });
  if (!appt || appt.userId !== userId) throw new PaymentFlowError(msg("BOOKING_NOT_FOUND"), "NOT_FOUND");
  if (!byAdmin) assertNotRetroactiveForCustomer(appt);
  const minutes = balanceMinutesOf(appt);
  priceFor(appt, hourlyAgorotFor(await getRegularPricing(), appt.room.key)); // מוודא שהמשך ניתן לתמחור

  if (appt.status === "CONFIRMED" && appt.paidFromBalanceMinutes === minutes && appt.paidCashAgorot === 0) {
    return { outcome: "ALREADY_CONFIRMED", appointmentId, minutes };
  }
  assertActiveHold(appt, now);
  await assertBookable(appt.startTime, appt.endTime, appt.source, appt.userId);

  // אם נפתח תשלום בכסף והלקוח עבר לשלם מיתרה: מבטלים אותו קודם (או מסיימים אותו אם כבר הצליח)
  await cancelPendingPayments(appt.id, provider, now);

  return prisma.$transaction(async (tx) => {
    await lockRoomZone(tx, appt.room.key);
    await lockAppointmentRow(tx, appt.id);
    const fresh = await tx.appointment.findUniqueOrThrow({ where: { id: appt.id } });
    // בקשה מקבילה כבר אישרה מיתרה: אידמפוטנטי, בלי ניכוי נוסף (הבדיקה אחרי הנעילה, כי שם המצב סופי)
    if (fresh.status === "CONFIRMED" && fresh.paidFromBalanceMinutes === minutes && fresh.paidCashAgorot === 0) {
      return { outcome: "ALREADY_CONFIRMED" as const, appointmentId, minutes };
    }
    assertActiveHold(fresh, now);

    const inFlight = await tx.payment.count({
      where: { appointmentId: appt.id, purpose: "BOOKING", status: { in: ["PENDING", "SUCCEEDED"] } },
    });
    if (inFlight > 0) throw new PaymentFlowError(msg("PAYMENT_IN_PROGRESS"), "CONFLICT");
    if (await hasBlockingConflict(tx, appt, appt.room.key, now)) {
      throw new PaymentFlowError(msg("ROOM_TAKEN"), "CONFLICT");
    }

    await lockUserBalances(tx, userId);
    const consumed = await consumeBalance(tx, { userId, appointmentId: appt.id, minutes, now, workshop: isWorkshopRoom(appt.room.key) });
    if (!consumed.ok) throw new PaymentFlowError(msg("INSUFFICIENT_BALANCE", { workshop: isWorkshopRoom(appt.room.key) }), "INSUFFICIENT_BALANCE");

    await tx.appointment.update({
      where: { id: appt.id },
      data: {
        status: "CONFIRMED",
        holdExpiresAt: null,
        paymentStatus: "PAID",
        paidFromBalanceMinutes: minutes,
        paidCashAgorot: 0,
      },
    });
    return { outcome: "CONFIRMED" as const, appointmentId, minutes };
  });
}

// ───────────────────────────── אימות ואישור ─────────────────────────────

export type FinalizeOutcome =
  | "CONFIRMED"
  | "ALREADY_CONFIRMED"
  | "PENDING"
  | "PAYMENT_FAILED"
  | "PAYMENT_CANCELLED"
  | "AMOUNT_MISMATCH"
  | "LATE_REFUNDED"
  | "LATE_REFUND_FAILED"
  | "BALANCE_CHANGED_REFUNDED"
  | "BALANCE_CHANGED_REFUND_FAILED";

export interface FinalizeResult {
  outcome: FinalizeOutcome;
  paymentId: string;
  appointmentId: string;
}

type SettleKind = "late" | "balance";

/**
 * שולף את סטטוס התשלום מהספק (בצד השרת), מאמת סכום ובעלות, ומאשר את ההזמנה אם ורק אם התשלום הצליח וההחזקה בתוקף.
 * בתשלום משולב, באותה טרנזקציה מנוכות גם הדקות המתוכננות מהיתרה. אידמפוטנטי ובטוח להפעלה חוזרת/מקבילית.
 * תשלום שהצליח אחרי פקיעת ההחזקה, או שהיתרה כבר אינה מספיקה לחלק המתוכנן, אינו מאשר הזמנה ואינו מנכה דקות:
 * הוא מוחזר ללקוח במלואו וההזמנה מבוטלת.
 *
 * beforeApply: נקודת הזרקה לבדיקות בלבד, כדי לדמות כישלון זמני בין אישור הספק לעדכון ההזמנה.
 */
export async function finalizeBookingPayment(params: {
  paymentId: string;
  provider: PaymentProvider;
  now?: Date;
  beforeApply?: () => Promise<void>;
}): Promise<FinalizeResult> {
  const { paymentId, now = new Date(), beforeApply } = params;

  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { appointment: { include: { room: true } } } });
  if (!payment || payment.purpose !== "BOOKING" || !payment.appointment) {
    throw new PaymentFlowError(msg("PAYMENT_NOT_FOUND"), "NOT_FOUND");
  }
  const provider = await providerFor(prisma, payment.provider, params.provider);
  if (payment.provider !== provider.name || payment.environment !== environmentOf(provider)) {
    // תשלום SANDBOX לעולם לא ייפתר מול ספק LIVE ולהפך
    throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
  }
  const result = (outcome: FinalizeOutcome): FinalizeResult => ({
    outcome,
    paymentId: payment.id,
    appointmentId: payment.appointmentId!,
  });

  if (!payment.providerPaymentId) return result("PENDING");
  if (payment.status === "FAILED") return result("PAYMENT_FAILED");
  if (payment.status === "CANCELLED") {
    // כבר זוהה כתשלום כפול (קישור ישן שהוחלף) על הזמנה שאושרה: אין שום אימות נוסף מול Make, רק מצב ההחזר
    if (payment.failureCode === DUPLICATE_PAID_CODE) return settleDuplicateCancelled(payment, provider, result);
    // ייתכן שהתשלום בוטל אצלנו (למשל תפוגת החזקה של 10 דקות) לפני שהספק אישר שום דבר, אבל אצל ספק שאין לו API
    // לבטל עמוד תשלום פתוח (כיום Grow) הלקוח יכול להשלים את התשלום בכל זאת, מאוחר יותר. מאמתים מול הספק פעם
    // נוספת - בדיוק כמו תשלום SUCCEEDED "מאוחר" למטה - ואם אכן הצליח, לא מאשרים הזמנה שכבר שוחררה/נמכרה מחדש
    // אלא מבטיחים החזר (settledResult).
    const verifiedLate = await provider.getPaymentStatus(payment.providerPaymentId).catch(() => undefined);
    if (
      verifiedLate?.providerPaymentId === payment.providerPaymentId &&
      verifiedLate.status === "SUCCEEDED" &&
      verifiedLate.amountAgorot === payment.amountAgorot
    ) {
      // התשלום בוטל אצלנו, ולכן אינו יכול היה לאשר את ההזמנה. אם ההזמנה כבר אושרה (בתשלום אחר או מיתרה), זה תשלום כפול:
      // אינדקס ייחודי במסד מתיר תשלום מוצלח אחד בלבד להזמנה, ולכן לא מסמנים אותו SUCCEEDED אלא מחזירים אותו כפי שהוא
      if (payment.appointment.status === "CONFIRMED") return settleDuplicateCancelled(payment, provider, result);
      let count = 0;
      try {
        ({ count } = await prisma.payment.updateMany({
          where: { id: payment.id, status: "CANCELLED" },
          data: { status: "SUCCEEDED", paidAt: now, failureCode: null },
        }));
      } catch (err) {
        // הזמנה שאושרה במקביל (תשלום מוצלח אחר): אותו טיפול כמו תשלום כפול
        if (isUniqueViolation(err)) return settleDuplicateCancelled(payment, provider, result);
        throw err;
      }
      if (count === 1) await audit(payment.id, "status", "ok", "late_success_after_cancel");
      return settledResult(payment.id, payment.appointment.status, provider, result, "late");
    }
    return result("PAYMENT_CANCELLED");
  }
  if (payment.status === "SUCCEEDED") {
    return settledResult(payment.id, payment.appointment.status, provider, result, "late");
  }

  const verified = await provider.getPaymentStatus(payment.providerPaymentId);
  if (verified.providerPaymentId !== payment.providerPaymentId) {
    throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
  }
  if (verified.amountAgorot !== payment.amountAgorot) {
    // הסכום שהספק גבה שונה ממה ששמרנו אצלנו: לא מאשרים אוטומטית. נדרש טיפול ידני
    await audit(payment.id, "status", "error", "amount_mismatch");
    return result("AMOUNT_MISMATCH");
  }

  if (verified.status === "PENDING") return result("PENDING");
  if (verified.status === "FAILED" || verified.status === "CANCELLED") {
    await prisma.payment.updateMany({
      where: { id: payment.id, status: "PENDING" },
      data: { status: verified.status, failureCode: verified.failureCode ?? null },
    });
    if (payment.discountAgorot > 0) {
      // תשלום שנכשל/בוטל לא צורך את ההטבה: המקום השמור משתחרר ואפשר לנסות שוב
      await releaseTrialDiscountReservation(payment.userId, payment.appointmentId!);
    }
    await audit(payment.id, "status", "ok", verified.status.toLowerCase());
    return result(verified.status === "FAILED" ? "PAYMENT_FAILED" : "PAYMENT_CANCELLED");
  }

  await beforeApply?.();

  const applied = await prisma.$transaction(async (tx): Promise<"CONFIRMED" | "LATE" | "BALANCE"> => {
    await lockRoomZone(tx, payment.appointment!.room.key);
    await lockAppointmentRow(tx, payment.appointmentId!);
    await lockPaymentRow(tx, payment.id);

    const pay = await tx.payment.findUniqueOrThrow({ where: { id: payment.id } });
    const appt = await tx.appointment.findUniqueOrThrow({ where: { id: payment.appointmentId! } });
    if (pay.status !== "SUCCEEDED") {
      await tx.payment.update({ where: { id: pay.id }, data: { status: "SUCCEEDED", paidAt: now, failureCode: null } });
    }
    if (appt.status === "CONFIRMED" && appt.paymentStatus === "PAID") {
      // ההזמנה כבר אושרה: אם זה התשלום שאישר אותה - תקין; אחרת זה תשלום כפול (קישור ישן) שיוחזר ולא יאשר דבר
      return (await isConfirmingPayment(tx, pay.id)) ? "CONFIRMED" : "LATE";
    }

    const holdActive = appt.status === "PENDING_PAYMENT" && !!appt.holdExpiresAt && appt.holdExpiresAt.getTime() > now.getTime();
    if (holdActive && !(await hasBlockingConflict(tx, appt, payment.appointment!.room.key, now))) {
      if (pay.packageMinutes > 0) {
        await lockUserBalances(tx, appt.userId);
        const consumed = await consumeBalance(tx, {
          userId: appt.userId,
          appointmentId: appt.id,
          minutes: pay.packageMinutes,
          now,
          workshop: isWorkshopRoom(payment.appointment!.room.key),
        });
        if (!consumed.ok) {
          // היתרה השתנתה בזמן התשלום (נוצלה/פגה). לא מנכים כלום ולא מאשרים; הכסף יוחזר
          await tx.appointment.update({ where: { id: appt.id }, data: { status: "CANCELLED", holdExpiresAt: null } });
          if (pay.discountAgorot > 0) await releaseTrialDiscountReservationTx(tx, appt.userId, appt.id);
          return "BALANCE";
        }
      }
      await tx.appointment.update({
        where: { id: appt.id },
        data: {
          status: "CONFIRMED",
          holdExpiresAt: null,
          paymentStatus: "PAID",
          paidFromBalanceMinutes: pay.packageMinutes,
          paidCashAgorot: pay.amountAgorot,
          // המחיר הסופי שסוכם כולל ההנחה שניתנה בפועל (בסיס לחיובי מדיניות עתידיים)
          // הנחת הזמנה ראשונה והנחת מנהל לעולם לא מצטברות, ולכן הסכום כאן הוא תמיד הנחה אחת
          ...(appt.agreedListPriceAgorot != null && pay.discountAgorot + pay.adminDiscountAgorot > 0
            ? {
                agreedDiscountAgorot: pay.discountAgorot + pay.adminDiscountAgorot,
                agreedPriceAgorot: Math.max(0, appt.agreedListPriceAgorot - pay.discountAgorot - pay.adminDiscountAgorot),
              }
            : {}),
        },
      });
      if (pay.discountAgorot > 0 && pay.discountOnce) await markTrialDiscountUsedTx(tx, appt.userId);
      if (pay.discountAgorot > 0 && pay.discountPromoOnce) await markPromotionUsed(tx, appt.userId, pay.promotionId!, now);
      // מה שנשמר להזמנה ולא נוצל בה משתחרר
      await releaseTrialDiscountReservationTx(tx, appt.userId, appt.id);
      return "CONFIRMED";
    }
    if (appt.status === "PENDING_PAYMENT") {
      await tx.appointment.update({ where: { id: appt.id }, data: { status: "CANCELLED", holdExpiresAt: null } });
      if (pay.discountAgorot > 0) await releaseTrialDiscountReservationTx(tx, appt.userId, appt.id);
    }
    return "LATE";
  });

  if (applied === "CONFIRMED") {
    await audit(payment.id, "status", "ok", "confirmed");
    return result("CONFIRMED");
  }
  await audit(payment.id, "status", "ok", applied === "BALANCE" ? "balance_changed" : "late_payment");
  return settledResult(payment.id, "CANCELLED", provider, result, applied === "BALANCE" ? "balance" : "late");
}

/** תשלום שהצליח: אם ההזמנה מאושרת הכול תקין; אחרת (איחור/ביטול/שינוי יתרה) מבטיחים שהכסף הוחזר */
async function settledResult(
  paymentId: string,
  appointmentStatus: string,
  provider: PaymentProvider,
  result: (o: FinalizeOutcome) => FinalizeResult,
  kind: SettleKind
): Promise<FinalizeResult> {
  // הזמנה מאושרת פוטרת מהחזר רק אם התשלום הזה הוא שאישר אותה. תשלום נוסף (קישור ישן/כפול) מוחזר
  const duplicate = appointmentStatus === "CONFIRMED" && !(await isConfirmingPayment(prisma, paymentId));
  if (appointmentStatus === "CONFIRMED" && !duplicate) return result("ALREADY_CONFIRMED");
  try {
    await refundPaymentFull({
      paymentId,
      provider,
      reason: duplicate ? "duplicate_payment_for_confirmed_booking" : kind === "balance" ? "balance_changed_during_payment" : "late_payment_no_confirmation",
    });
    return result(kind === "balance" ? "BALANCE_CHANGED_REFUNDED" : "LATE_REFUNDED");
  } catch (err) {
    console.error("[payments] settle refund failed", err instanceof Error ? err.message : "unknown");
    await alertRefundNeeded(paymentId, provider);
    return result(kind === "balance" ? "BALANCE_CHANGED_REFUND_FAILED" : "LATE_REFUND_FAILED");
  }
}

/** סימון על תשלום שבוטל אצלנו ושולם בכל זאת, אחרי שההזמנה כבר אושרה: תשלום כפול שיש להחזיר (לא נבדק שוב מול Make) */
export const DUPLICATE_PAID_CODE = "duplicate_paid";

/**
 * תשלום כפול בקישור שבוטל (למשל קישור ישן שהוחלף) להזמנה שכבר אושרה: ההזמנה לא נפגעת. מסומן פעם אחת (failureCode),
 * נוצרת רשומת החזר ממתינה אחת, ובספק בלי API החזר (Make) נשלחת התראה למנהל, שמבצע את ההחזר ב-Grow ומסמן אותו.
 */
async function settleDuplicateCancelled(
  payment: { id: string },
  provider: PaymentProvider,
  result: (o: FinalizeOutcome) => FinalizeResult
): Promise<FinalizeResult> {
  const { count } = await prisma.payment.updateMany({ where: { id: payment.id, status: "CANCELLED", failureCode: null }, data: { failureCode: DUPLICATE_PAID_CODE } });
  if (count === 1) await audit(payment.id, "status", "ok", "duplicate_paid_after_confirmation");
  try {
    await refundPaymentFull({ paymentId: payment.id, provider, reason: "duplicate_payment_for_confirmed_booking", allowCancelled: true });
    return result("LATE_REFUNDED");
  } catch (err) {
    console.error("[payments] duplicate refund failed", err instanceof Error ? err.message : "unknown");
    await alertRefundNeeded(payment.id, provider);
    return result("LATE_REFUND_FAILED");
  }
}

/**
 * התשלום שאישר את ההזמנה הוא התשלום המוצלח הראשון שלה (לפי paidAt, ואז מזהה) והסכום שלו הוא מה שנרשם בהזמנה.
 * כל תשלום מוצלח אחר באותה הזמנה (קישור ישן שהוחלף, תשלום כפול, או הזמנה שאושרה מיתרה) הוא כפול ויש להחזיר אותו.
 */
async function isConfirmingPayment(db: Pick<typeof prisma, "payment" | "appointment">, paymentId: string): Promise<boolean> {
  const pay = await db.payment.findUnique({ where: { id: paymentId }, select: { id: true, appointmentId: true, amountAgorot: true, paidAt: true } });
  if (!pay?.appointmentId) return false;
  const appt = await db.appointment.findUnique({ where: { id: pay.appointmentId }, select: { paidCashAgorot: true } });
  if (!appt || appt.paidCashAgorot !== pay.amountAgorot) return false;
  const earlier = await db.payment.count({
    where: {
      appointmentId: pay.appointmentId,
      purpose: "BOOKING",
      status: "SUCCEEDED",
      id: { not: pay.id },
      ...(pay.paidAt ? { OR: [{ paidAt: { lt: pay.paidAt } }, { paidAt: pay.paidAt, id: { lt: pay.id } }] } : {}),
    },
  });
  return earlier === 0;
}

/**
 * תשלום שהתקבל וההזמנה לא אושרה, וההחזר אינו אוטומטי (Make אינו תומך בהחזר): רשומת ההחזר נשארת ממתינה, ונשלחת
 * התראה אחת למנהל (נשמרת ונוסה שוב עד הצלחה). ההחזר עצמו מבוצע ב-Grow ומסומן בניהול ההחזרים (resolveRefundManually).
 */
async function alertRefundNeeded(paymentId: string, provider: PaymentProvider) {
  try {
    const p = await prisma.payment.findUnique({ where: { id: paymentId }, select: { amountAgorot: true } });
    await sendOpsAlertOnce({ kind: "BOOKING_REFUND_NEEDED", paymentId, environment: environmentOf(provider), amountAgorot: p?.amountAgorot });
  } catch {
    // התראה אינה מפילה את עיבוד התשלום
  }
}

// ───────────────────────────── החזרים ─────────────────────────────

/**
 * החזר מלא של היתרה שטרם הוחזרה, דרך שכבת הספק. מפתח אחד לכל תשלום (refund-full:<id>) לכל מסלולי ההחזר
 * (איחור, שינוי יתרה, ביטול, אישור מנהל), ולכן אי אפשר להחזיר פעמיים. כשל בספק משאיר שורת Refund ממתינה לניסיון חוזר.
 */
export async function refundPaymentFull(params: {
  paymentId: string;
  provider: PaymentProvider;
  reason: string;
  createdById?: string;
  /** תשלום כפול שבוטל אצלנו ושולם בכל זאת (ראו settleDuplicateCancelled): מותר להחזיר אותו אף שאינו SUCCEEDED */
  allowCancelled?: boolean;
}) {
  const { paymentId, reason, createdById, allowCancelled = false } = params;
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { refunds: true } });
  const manual = payment?.provider === MANUAL_PROVIDER;
  if (!payment || (!manual && !payment.providerPaymentId)) throw new PaymentFlowError(msg("PAYMENT_NOT_FOUND"), "NOT_FOUND");
  if (payment.status !== "SUCCEEDED" && !(allowCancelled && payment.status === "CANCELLED")) throw new PaymentFlowError("ניתן להחזיר רק תשלום שהצליח", "INVALID");
  const provider = manual ? params.provider : await providerFor(prisma, payment.provider, params.provider);
  if (!manual && (payment.provider !== provider.name || payment.environment !== environmentOf(provider))) {
    throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
  }

  const key = `refund-full:${payment.id}`;
  let refund = payment.refunds.find((r) => r.idempotencyKey === key);
  if (refund?.status === "SUCCEEDED") return refund;

  if (!refund) {
    const refundedSoFar = payment.refunds.filter((r) => r.status !== "FAILED").reduce((sum, r) => sum + r.amountAgorot, 0);
    const remaining = payment.amountAgorot - refundedSoFar;
    if (remaining <= 0) return null;
    try {
      refund = await prisma.refund.create({
        data: { paymentId: payment.id, amountAgorot: remaining, status: "PENDING", reason, idempotencyKey: key, createdById },
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      refund = await prisma.refund.findUniqueOrThrow({ where: { idempotencyKey: key } });
      if (refund.status === "SUCCEEDED") return refund;
    }
  }

  // תשלום במזומן/העברה: אין ספק להחזיר דרכו. ההחזר נשאר "ממתין" בתור ההחזרים הידני עד שמנהל מתעד שבוצע
  if (manual) return refund;

  try {
    const res = await provider.refund({
      providerPaymentId: payment.providerPaymentId!,
      amountAgorot: refund.amountAgorot,
      idempotencyKey: key,
      reason,
    });
    if (res.status !== "SUCCEEDED") throw new Error("refund_not_succeeded");
    const done = await prisma.$transaction(async (tx) => {
      const updated = await tx.refund.update({
        where: { id: refund!.id },
        data: { status: "SUCCEEDED", providerRefundId: res.providerRefundId },
      });
      if (payment.appointmentId) {
        // רק הזמנה שבוטלה מסומנת "הוחזר". החזר של תשלום כפול על הזמנה מאושרת אינו משנה את סטטוס התשלום שלה
        await tx.appointment.updateMany({ where: { id: payment.appointmentId, status: { not: "CONFIRMED" } }, data: { paymentStatus: "REFUNDED" } });
      }
      return updated;
    });
    await audit(payment.id, "refund", "ok");
    return done;
  } catch (err) {
    await audit(payment.id, "refund", "error", err instanceof Error ? err.name : "unknown");
    throw err;
  }
}

// ───────────────────────────── ביטול ─────────────────────────────

export type CancelOutcome =
  | "ALREADY_CANCELLED"
  | "HOLD_CANCELLED"
  | "CANCELLED_NO_PAYMENT"
  | "REFUNDED"
  | "MINUTES_RESTORED"
  | "CANCELLED_NO_REFUND"
  /** ביטול מאוחר (פחות מ-24 שעות) של הזמנה מאושרת שלא שולמה: נוצר חוב במחיר המלא (ללא חיוב בכרטיס) */
  | "CANCELLED_LATE_DEBT"
  | "CANCELLED_REFUND_PENDING";

export interface CancelResult {
  outcome: CancelOutcome;
  /** דקות שחזרו למקור שעדיין בתוקף */
  minutesRestored: number;
  /** דקות שהפכו לזיכוי של 30 יום (המקור פג) */
  creditedMinutes: number;
  /** חוב פתוח שבוטל בעקבות ביטול מוקדם */
  debtWaived: boolean;
  /** חוב ביטול מאוחר שנוצר (אגורות; 0 = לא נוצר) */
  lateCancelDebtAgorot?: number;
}

const noRestore: Omit<CancelResult, "outcome"> = { minutesRestored: 0, creditedMinutes: 0, debtWaived: false };

/**
 * מבטל הזמנה. החזקה: מבוטלת והתשלום הממתין מבוטל (לא נוצל דבר, לכן אין מה להחזיר).
 * הזמנה מאושרת: ביטול לפחות 24 שעות לפני ההתחלה (בדיוק 24 מזכה), או חריג מנהל, מחזיר את הדקות שנוצלו מיתרה
 * (אל המקור אם בתוקף, אחרת לזיכוי של 30 יום מרגע הביטול), מחזיר את התשלום בכסף, ומבטל חוב משויך.
 * ביטול מאוחר מבטל את ההזמנה בלי החזר ובלי להחזיר דקות; מנהל יכול לאשר חריג אחר כך (approveCancellationRefund).
 */
export async function cancelBooking(params: {
  appointmentId: string;
  requester: { id: string; role: string };
  provider: PaymentProvider;
  now?: Date;
  /** חריג מנהל: מתייחס לביטול כאילו בוצע מוקדם. נתמך רק למבקש מנהל */
  adminException?: boolean;
}): Promise<CancelResult> {
  const { appointmentId, requester, provider, now = new Date(), adminException = false } = params;
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, include: { room: true } });
  const isAdmin = requester.role === "ADMIN";
  if (!appt || (!isAdmin && appt.userId !== requester.id)) throw new PaymentFlowError(msg("BOOKING_NOT_FOUND"), "NOT_FOUND");
  if (appt.status === "CANCELLED") return { outcome: "ALREADY_CANCELLED", ...noRestore };
  // מופע של משמרת קבועה אינו מבוטל כאן: מסלול המשמרות הוא היחיד שמטפל בחיוב ובהחזר שלו
  if ((await prisma.shiftOccurrence.count({ where: { appointmentId } })) > 0) {
    throw new PaymentFlowError("זהו מופע של משמרת קבועה. שינוי או ביטול מחייבים אישור מנהל", "CONFLICT");
  }

  // ביטול ע"י מנהל של הזמנה שנקלטה בדיעבד הוא תיקון רישום: מטופל כחריג מנהל (החזר, החזרת שעות ומחילת חוב)
  const eligible = isAutoRefundEligible({ startTime: appt.startTime, now, adminException: isAdmin && (adminException || isRetroactive(appt)) });

  const cancelled = await prisma.$transaction(async (tx) => {
    await lockRoomZone(tx, appt.room.key);
    await lockAppointmentRow(tx, appt.id);
    const { count } = await tx.appointment.updateMany({
      where: { id: appt.id, status: { in: ["CONFIRMED", "PENDING_PAYMENT"] } },
      data: { status: "CANCELLED", holdExpiresAt: null },
    });
    if (count !== 1) return null;
    if (appt.status !== "CONFIRMED") return noRestore;
    if (!eligible) {
      // ביטול מאוחר: אין החזר ואין החזרת שעות. הזמנה שלא שולמה ואין לה חוב מקבלת חוב במחיר המלא (פעם אחת, בלי כפילות)
      const debt = await createLateCancellationDebt(tx, { appt, actorId: requester.id });
      return { ...noRestore, lateCancelDebtAgorot: debt?.amountAgorot ?? 0 };
    }

    // ההחזרה והביטול אטומיים: אם אחד נכשל שניהם מתבטלים, ואי אפשר להחזיר פעמיים
    await lockUserBalances(tx, appt.userId);
    const restored = await restoreAppointmentBalance(tx, { userId: appt.userId, appointmentId: appt.id, now });
    const debtWaived = await waiveOpenDebtForAppointment(tx, appt.id, requester.id, now, "cancellation_24h_or_more");
    return { minutesRestored: restored.restoredMinutes, creditedMinutes: restored.creditedMinutes, debtWaived };
  });
  if (!cancelled) return { outcome: "ALREADY_CANCELLED", ...noRestore };

  if (appt.status === "PENDING_PAYMENT") {
    await cancelPendingPayments(appt.id, provider, now);
    return { outcome: "HOLD_CANCELLED", ...noRestore };
  }

  const paid = await paidPaymentsOf(appt.id);
  if (cancelled.lateCancelDebtAgorot) return { outcome: "CANCELLED_LATE_DEBT", ...cancelled };
  if (paid.length === 0 && appt.paidFromBalanceMinutes === 0) return { outcome: "CANCELLED_NO_PAYMENT", ...cancelled };
  if (!eligible) return { outcome: "CANCELLED_NO_REFUND", ...cancelled };
  if (paid.length === 0) return { outcome: "MINUTES_RESTORED", ...cancelled };

  // תשלום דחוי שהוסדר (גם בחלקים) מוחזר כמו תשלום רגיל: כל תשלום בנפרד
  let pending = false;
  for (const p of paid) {
    try {
      const refund = await refundPaymentFull({ paymentId: p.id, provider, reason: "cancellation_24h_or_more" });
      if (refund?.status === "PENDING") pending = true;
    } catch (err) {
      console.error("[payments] cancellation refund failed", err instanceof Error ? err.message : "unknown");
      await alertRefundNeeded(p.id, provider);
      pending = true;
    }
  }
  return { outcome: pending ? "CANCELLED_REFUND_PENDING" : "REFUNDED", ...cancelled };
}

/** תשלומים שהצליחו על ההזמנה: התשלום המקורי, או הסדרות של תשלום דחוי */
function paidPaymentsOf(appointmentId: string) {
  return prisma.payment.findMany({ where: { appointmentId, purpose: { in: ["BOOKING", "DEBT"] }, status: "SUCCEEDED" }, orderBy: { createdAt: "asc" } });
}

/**
 * מנהל מאשר חריג להזמנה שבוטלה: מחזיר דקות שנוצלו (אם טרם הוחזרו), מחזיר את התשלום בכסף, ואופציונלית מוותר על
 * החוב המשויך. אידמפוטנטי: אין החזר כפול של כסף או דקות, גם אם הביטול כבר היה מוקדם.
 */
export async function approveCancellationRefund(params: {
  appointmentId: string;
  adminId: string;
  provider: PaymentProvider;
  waiveDebt?: boolean;
  now?: Date;
}) {
  const { appointmentId, adminId, provider, waiveDebt = false, now = new Date() } = params;
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") throw new PaymentFlowError(msg("ADMIN_ONLY"), "FORBIDDEN");

  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, include: { debt: true } });
  if (!appt) throw new PaymentFlowError(msg("BOOKING_NOT_FOUND"), "NOT_FOUND");
  if (appt.status !== "CANCELLED") throw new PaymentFlowError("ניתן לאשר חריג רק להזמנה מבוטלת", "CONFLICT");
  const paid = await paidPaymentsOf(appointmentId);
  const hasOpenDebt = appt.debt?.status === "OPEN" || appt.debt?.status === "IN_REVIEW";
  if (paid.length === 0 && appt.paidFromBalanceMinutes === 0 && !(waiveDebt && hasOpenDebt)) {
    throw new PaymentFlowError("אין תשלום, דקות או חוב לטיפול בהזמנה זו", "NOT_FOUND");
  }

  const handled = await prisma.$transaction(async (tx) => {
    await lockAppointmentRow(tx, appt.id);
    await lockUserBalances(tx, appt.userId);
    const restored = await restoreAppointmentBalance(tx, { userId: appt.userId, appointmentId: appt.id, now });
    let debtWaived = false;
    if (waiveDebt) {
      debtWaived = await waiveOpenDebtForAppointment(tx, appt.id, adminId, now, "admin_approved_exception");
    }
    return { minutesRestored: restored.restoredMinutes, creditedMinutes: restored.creditedMinutes, debtWaived };
  });

  let refund: Awaited<ReturnType<typeof refundPaymentFull>> = null;
  for (const p of paid) refund = await refundPaymentFull({ paymentId: p.id, provider, reason: "admin_approved_exception", createdById: adminId });
  return { refund, ...handled };
}

/** מבטל תשלומים ממתינים של הזמנה. אם הספק כבר גבה (לא ניתן לבטל), מפעיל אימות שיחזיר את הכסף */
async function cancelPendingPayments(appointmentId: string, provider: PaymentProvider, now: Date) {
  const pending = await prisma.payment.findMany({ where: { appointmentId, purpose: "BOOKING", status: "PENDING" } });
  for (const p of pending) {
    try {
      if (p.providerPaymentId) await (await providerFor(prisma, p.provider, provider)).cancelPayment(p.providerPaymentId);
      await prisma.payment.updateMany({ where: { id: p.id, status: "PENDING" }, data: { status: "CANCELLED" } });
      if (p.discountAgorot > 0) await releaseTrialDiscountReservation(p.userId, appointmentId);
      await audit(p.id, "cancel", "ok");
    } catch {
      await audit(p.id, "cancel", "error", "cancel_rejected");
      try {
        await finalizeBookingPayment({ paymentId: p.id, provider, now });
      } catch (err) {
        console.error("[payments] finalize after failed cancel", err instanceof Error ? err.message : "unknown");
      }
    }
  }
}

// ───────────────────────────── ניקוי והתאמה ─────────────────────────────

/**
 * שחרור הנחת ההתנסות השמורה להזמנה שפקעה. נקרא רק אחרי שההזמנה הפכה ל-CANCELLED בעדכון מותנה (ולכן לא יכולה עוד
 * להיות מאושרת) ואחרי ש-cancelPendingPayments אימת/סגר את התשלומים הממתינים שלה. הזמנה שאושרה בינתיים, או שתשלום
 * מקביל שלה אושר, אינה מגיעה לכאן: ההנחה אצלה כבר סומנה כמנוצלת וה-updateMany המותנה לא ישנה דבר.
 */
async function releaseExpiredHoldDiscount(appointmentId: string) {
  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { userId: true, status: true } });
  if (appt?.status !== "CANCELLED") return;
  await releaseTrialDiscountReservation(appt.userId, appointmentId);
}

/** מבטל החזקות שפגו. לא תנאי לזמינות (פקיעה נבדקת מול הזמן); זה רק סדר בנתונים. בטוח להרצה מקבילית וחוזרת */
export async function expireStaleHolds(params: { provider: PaymentProvider; now?: Date }) {
  const { provider, now = new Date() } = params;
  const stale = await prisma.appointment.findMany({
    // החזקות של משמרת ממתינה לתשלום משוחררות רק דרך expireStaleShiftPurchases (שמאמת מול הספק ומשחרר את המשמרת כולה)
    where: { status: "PENDING_PAYMENT", holdExpiresAt: { lte: now }, source: { not: "SHIFT" } },
    select: { id: true },
  });
  let expired = 0;
  for (const { id } of stale) {
    const { count } = await prisma.appointment.updateMany({
      where: { id, status: "PENDING_PAYMENT", holdExpiresAt: { lte: now } },
      data: { status: "CANCELLED", holdExpiresAt: null },
    });
    expired += count;
    await cancelPendingPayments(id, provider, now);
    if (count === 1) await releaseExpiredHoldDiscount(id);
  }
  return { expired };
}

// ───────────────────────────── שיגור לפי סוג תשלום ─────────────────────────────

export type AnyFinalizeResult = FinalizeResult | PackageFinalizeResult | ShiftFinalizeResult | DebtFinalizeResult;

/** מאמת ומסיים תשלום לפי מטרתו: הזמנה או רכישת חבילה */
export async function finalizePayment(params: {
  paymentId: string;
  provider: PaymentProvider;
  now?: Date;
  /** התראת ספק: לבדוק שוב גם רכישת חבילה שכבר הופעלה, לזיהוי חיוב נוסף (ראו finalizePackagePayment) */
  recheck?: boolean;
}): Promise<AnyFinalizeResult> {
  const { recheck, ...rest } = params;
  const payment = await prisma.payment.findUnique({ where: { id: params.paymentId }, select: { purpose: true } });
  if (!payment) throw new PaymentFlowError(msg("PAYMENT_NOT_FOUND"), "NOT_FOUND");
  if (payment.purpose === "BOOKING") return finalizeBookingPayment(rest);
  if (payment.purpose === "PACKAGE") return finalizePackagePayment({ ...rest, recheck });
  if (payment.purpose === "SHIFT_PURCHASE") return finalizeShiftPayment({ ...rest, recheck });
  if (payment.purpose === "DEBT") return finalizeDebtPayment(rest);
  throw new PaymentFlowError("סוג תשלום לא נתמך", "INVALID");
}

/**
 * מתאם תשלומים שנתקעו במצב ממתין (webhook שלא הגיע, קריסה בין אישור הספק לעדכון, או קריסה לפני שמירת מזהה הספק).
 * מיועד להרצה תקופתית בעתיד; עדיין לא מחובר לשום Cron.
 */
export async function reconcilePendingPayments(params: { provider: PaymentProvider; olderThanMs?: number; now?: Date; limit?: number }) {
  const { provider, olderThanMs = 60_000, now = new Date(), limit = 100 } = params;
  const candidates = await prisma.payment.findMany({
    where: {
      purpose: { in: ["BOOKING", "PACKAGE", "SHIFT_PURCHASE", "DEBT"] },
      status: "PENDING",
      provider: provider.name,
      environment: environmentOf(provider),
      createdAt: { lte: new Date(now.getTime() - olderThanMs) },
    },
    orderBy: { createdAt: "asc" },
    take: limit,
  });
  const results: AnyFinalizeResult[] = [];
  const errors: string[] = [];
  for (const p of candidates) {
    try {
      if (!p.providerPaymentId) {
        // לא נשמר מזהה הספק: ניסיון אידמפוטנטי לאחזר אותו (אם הבקשה לספק לא נוצרה, ייווצר עכשיו)
        const shiftId = p.purpose === "SHIFT_PURCHASE" ? (await prisma.shift.findFirst({ where: { purchasePaymentId: p.id }, select: { id: true } }))?.id : undefined;
        if (p.purpose === "SHIFT_PURCHASE" && !shiftId) continue;
        const debt = p.purpose === "DEBT" && p.debtId ? await prisma.debt.findUnique({ where: { id: p.debtId }, select: { packageId: true, shiftId: true } }) : null;
        const req = await provider.createPaymentRequest(debt ? debtPaymentRequest(p, !!debt.packageId || !!debt.shiftId) : {
          amountAgorot: p.amountAgorot,
          currency: "ILS",
          description: p.purpose === "PACKAGE" ? `רכישת חבילת ${p.packageHours} שעות` : p.purpose === "SHIFT_PURCHASE" ? "רכישת משמרת: 12 מפגשים" : "תשלום על הזמנת חדר",
          idempotencyKey: p.idempotencyKey,
          customerRef: p.userId,
          metadata: shiftId
            ? { shiftId, paymentId: p.id, maxPayments: String(maxPaymentsForAmount(p.amountAgorot)) }
            : p.appointmentId
              ? { appointmentId: p.appointmentId }
              : { packageHours: String(p.packageHours), paymentId: p.id, maxPayments: String(maxPaymentsForAmount(p.amountAgorot)) },
        });
        await prisma.payment.updateMany({ where: { id: p.id, providerPaymentId: null }, data: { providerPaymentId: req.providerPaymentId } });
      }
      results.push(await finalizePayment({ paymentId: p.id, provider, now }));
    } catch (err) {
      errors.push(`${p.id}: ${err instanceof Error ? err.name : "error"}`);
    }
  }
  return { results, errors };
}

// ───────────────────────────── webhook ─────────────────────────────

export type WebhookOutcome = "PROCESSED" | "DUPLICATE" | "DEFERRED" | "IGNORED";

/**
 * מעבד התראת ספק. החתימה מאומתת בספק (זורק WebhookVerificationError). ההתראה היא טריגר בלבד: הסטטוס נשלף שוב
 * מהספק. כפילות מזוהה לפי (provider, eventId). אירוע שהתשלום שלו עדיין לא ידוע אצלנו נשאר לא מעובד (DEFERRED)
 * כדי שניסיון חוזר של הספק או reconcile יטפלו בו.
 */
export async function handlePaymentWebhook(params: {
  provider: PaymentProvider;
  rawBody: string;
  headers: Record<string, string | undefined>;
  /** פרמטרי כתובת ההתראה (לספק שחותם את הכתובת עצמה) */
  query?: Record<string, string>;
  now?: Date;
}): Promise<{ outcome: WebhookOutcome; finalize?: AnyFinalizeResult }> {
  const { provider, rawBody, headers, query, now } = params;
  const event = await provider.parseWebhook({ rawBody, headers, query });

  try {
    await prisma.webhookEvent.create({ data: { provider: provider.name, eventId: event.eventId, type: event.type } });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await prisma.webhookEvent.findUnique({
      where: { provider_eventId: { provider: provider.name, eventId: event.eventId } },
    });
    if (existing?.processedAt) return { outcome: "DUPLICATE" };
  }

  const markProcessed = () =>
    prisma.webhookEvent.updateMany({
      where: { provider: provider.name, eventId: event.eventId, processedAt: null },
      data: { processedAt: new Date() },
    });

  if (event.type !== "payment.updated") {
    await markProcessed();
    return { outcome: "IGNORED" };
  }

  const payment = await prisma.payment.findFirst({
    where: { provider: provider.name, providerPaymentId: event.providerPaymentId, environment: environmentOf(provider) },
  });
  if (!payment) return { outcome: "DEFERRED" };

  const finalize = await finalizePayment({ paymentId: payment.id, provider, now, recheck: true });
  await markProcessed();
  // אישור לספק רק אחרי אימות וטיפול שהושלמו. בכל מצב אחר (ממתין, שגיאה, 503) לא מאשרים, והספק ישלח שוב
  if (event.acknowledge && isWebhookHandled(finalize.outcome)) {
    try {
      await event.acknowledge();
    } catch {
      // best-effort: הטיפול כבר הושלם; אישור שנכשל ינוסה בהתראה הבאה
    }
  }
  return { outcome: "PROCESSED", finalize };
}

/**
 * תוצאות שבהן התשלום אומת והטיפול בו הושלם, ולכן מותר לאשר לספק שההתראה התקבלה: זוכה (או כבר זוכה), או תועד
 * לבדיקה ידנית עם התראה למנהל. ממתין, נכשל, בוטל או אי-התאמת סכום אינם מאושרים, והספק ימשיך לשלוח
 */
const HANDLED_OUTCOMES: ReadonlySet<string> = new Set([
  "PACKAGE_ACTIVATED",
  "SHIFT_ACTIVATED",
  "ALREADY_ACTIVATED",
  "PAYMENT_REVIEW",
  "CONFIRMED",
  "ALREADY_CONFIRMED",
  // תשלום מאוחר/כפול: הוחזר, או נרשם החזר ממתין והמנהל קיבל התראה (נשמרת ונוסה שוב עד הצלחה)
  "LATE_REFUNDED",
  "LATE_REFUND_FAILED",
  "BALANCE_CHANGED_REFUNDED",
  "BALANCE_CHANGED_REFUND_FAILED",
  "DEBT_SETTLED",
  "ALREADY_SETTLED",
  "DEBT_ALREADY_CLOSED_REFUND",
]);
export function isWebhookHandled(outcome: string): boolean {
  return HANDLED_OUTCOMES.has(outcome);
}

// ───────────────────────────── תשלום ידני או דחוי להחזקת מנהל ─────────────────────────────

/**
 * מנהל משלים החזקה שיצר בלי סליקה: מזומן/העברה שהתקבלו בפועל (Payment ידני) או תשלום דחוי (חוב פתוח). אותם זמינות,
 * נעילות, תמחור והנחות כמו בתשלום באשראי, כך שהמחיר הסופי זהה בכל אמצעי. אינו משתמש ביתרות הלקוח. אידמפוטנטי: קריאה
 * חוזרת על הזמנה שכבר הושלמה באותה דרך אינה יוצרת תשלום או חוב נוסף.
 */
export async function settleHoldByAdmin(params: {
  appointmentId: string;
  adminId: string;
  method: unknown;
  provider: PaymentProvider;
  pricing: AdminPricingInput;
  expectedFinalAgorot: unknown;
  paidOn?: unknown;
  reference?: unknown;
  confirmReceived?: unknown;
  now?: Date;
}) {
  const { appointmentId, adminId, provider, pricing, now = new Date() } = params;
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") throw new PaymentFlowError(msg("ADMIN_ONLY"), "FORBIDDEN");
  const deferred = params.method === "DEFERRED";
  const receipt = deferred ? null : parseManualReceipt({ method: params.method, paidOn: params.paidOn, reference: params.reference, confirmReceived: params.confirmReceived }, now);

  const appt = await prisma.appointment.findUnique({ where: { id: appointmentId }, include: { room: true, debt: true } });
  if (!appt || appt.source !== "ADMIN") throw new PaymentFlowError(msg("BOOKING_NOT_FOUND"), "NOT_FOUND");
  const done = async () => {
    const fresh = await prisma.appointment.findUniqueOrThrow({ where: { id: appointmentId }, include: { debt: true, payments: { where: { purpose: "BOOKING", status: "SUCCEEDED" } } } });
    if (fresh.status !== "CONFIRMED") return null;
    if (deferred && fresh.debt) return { outcome: "ALREADY_CONFIRMED" as const, appointmentId, amountAgorot: fresh.debt.amountAgorot };
    if (!deferred && fresh.payments[0]?.manualMethod === receipt!.method) return { outcome: "ALREADY_CONFIRMED" as const, appointmentId, amountAgorot: fresh.payments[0].amountAgorot };
    return null;
  };
  const already = await done();
  if (already) return already;
  assertActiveHold(appt, now);
  await assertBookable(appt.startTime, appt.endTime, appt.source, appt.userId);
  // קישור אשראי שנפתח קודם לאותה החזקה מבוטל (ואם כבר שולם, ההזמנה מאושרת לפיו והקריאה נדחית)
  await cancelPendingPayments(appt.id, provider, now);
  const list = await listPriceOf(appt);

  return prisma.$transaction(async (tx) => {
    await lockRoomZone(tx, appt.room.key);
    await lockAppointmentRow(tx, appt.id);
    const fresh = await tx.appointment.findUniqueOrThrow({ where: { id: appt.id } });
    assertActiveHold(fresh, now);
    if ((await tx.payment.count({ where: { appointmentId, purpose: "BOOKING", status: { in: ["PENDING", "SUCCEEDED"] } } })) > 0) {
      throw new PaymentFlowError(msg("PAYMENT_IN_PROGRESS"), "CONFLICT");
    }
    if (await hasBlockingConflict(tx, appt, appt.room.key, now)) throw new PaymentFlowError(msg("ROOM_TAKEN"), "CONFLICT");

    const priced = pricing.mode === "REGULAR" ? null : computeAdminPrice(list, pricing);
    const discount = priced ? NO_DISCOUNT : await reserveDiscount(tx, fresh.userId, appt.id, list, 0, now);
    const { discountAgorot } = discount;
    const amountAgorot = priced ? priced.finalAgorot : list - discountAgorot;
    if (params.expectedFinalAgorot !== amountAgorot) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");

    const totalDiscount = discountAgorot + (priced?.discountAgorot ?? 0);
    await tx.appointment.update({
      where: { id: appt.id },
      data: {
        status: "CONFIRMED",
        holdExpiresAt: null,
        paymentStatus: deferred ? "DEBT" : "PAID",
        paidCashAgorot: deferred ? 0 : amountAgorot,
        ...(fresh.agreedListPriceAgorot != null && totalDiscount > 0
          ? { agreedDiscountAgorot: totalDiscount, agreedPriceAgorot: Math.max(0, fresh.agreedListPriceAgorot - totalDiscount) }
          : {}),
      },
    });
    if (discount.discountOnce) await markTrialDiscountUsedTx(tx, fresh.userId);
    if (discount.discountPromoOnce) await markPromotionUsed(tx, fresh.userId, discount.promotionId!, now);

    let paymentId: string | undefined;
    let debtId: string | undefined;
    if (deferred) {
      debtId = (await tx.debt.create({ data: { userId: fresh.userId, appointmentId: appt.id, amountAgorot, reason: "הזמנה בתשלום דחוי", createdById: adminId } })).id;
    } else {
      const attempts = await tx.payment.count({ where: { appointmentId, purpose: "BOOKING" } });
      paymentId = (
        await tx.payment.create({
          data: {
            userId: fresh.userId,
            appointmentId,
            purpose: "BOOKING",
            amountAgorot,
            ...discount,
            environment: environmentOf(provider),
            idempotencyKey: `booking:${appointmentId}:${attempts + 1}`,
            ...manualPaymentFields(receipt!, adminId, now),
            ...(priced
              ? { adminPricingMode: priced.mode, adminListPriceAgorot: priced.listAgorot, adminDiscountAgorot: priced.discountAgorot, adminDiscountBp: priced.discountBp, adminPricedById: adminId }
              : {}),
          },
        })
      ).id;
    }
    await writeAudit(tx, {
      action: deferred ? "BOOKING_APPROVED_WITH_DEBT" : "BOOKING_MANUAL_PAYMENT",
      adminId,
      userId: fresh.userId,
      entityType: "Appointment",
      entityId: appt.id,
      paymentId,
      outcome: "ok",
      after: { amountAgorot, listPriceAgorot: list, method: deferred ? "DEFERRED" : receipt!.method, debtId: debtId ?? null },
    });
    return { outcome: "CONFIRMED" as const, appointmentId, amountAgorot };
  });
}

// ───────────────────────────── הזמנת מנהל עם חוב ─────────────────────────────

/**
 * מנהל יוצר הזמנה מאושרת ללא תשלום מיידי, עם חוב פתוח בסכום המחיר הרגיל. עוברת את אותן בדיקות זמינות ונעילות
 * וההחזקה של 10 דקות, אך מושלמת מיד. חוב פתוח אינו חוסם את הלקוח אוטומטית. אינה משתמשת ביתרות הלקוח.
 */
export async function createAdminBookingWithDebt(params: {
  adminId: string;
  userId: string;
  roomKey: RoomKey;
  startTime: Date;
  endTime: Date;
  notes?: string;
  reason?: string;
  now?: Date;
  /** רץ בתוך אותה טרנזקציה שמאשרת את ההזמנה ויוצרת את החוב (למשל רישום ביומן ביקורת): נכשל = הכול מתבטל */
  onCreated?: (tx: Tx, created: { appointmentId: string; debtId: string; amountAgorot: number }) => Promise<void>;
}) {
  const { adminId, userId, roomKey, startTime, endTime, notes, reason, now = new Date(), onCreated } = params;
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") throw new PaymentFlowError(msg("ADMIN_ONLY"), "FORBIDDEN");
  const customer = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (!customer) throw new PaymentFlowError(msg("CUSTOMER_NOT_FOUND"), "NOT_FOUND");

  const hold = await createBookingHold({ userId, roomKey, startTime, endTime, notes, source: "ADMIN", now });
  const amountAgorot = await listPriceOf({ ...hold, room: { key: roomKey } });

  try {
    return await prisma.$transaction(async (tx) => {
      await lockRoomZone(tx, roomKey);
      await lockAppointmentRow(tx, hold.id);
      const appt = await tx.appointment.findUniqueOrThrow({ where: { id: hold.id } });
      if (appt.status === "CONFIRMED" && appt.paymentStatus === "DEBT") {
        return { appointment: appt, debt: await tx.debt.findUnique({ where: { appointmentId: appt.id } }) };
      }
      assertActiveHold(appt, now);
      const appointment = await tx.appointment.update({
        where: { id: appt.id },
        data: { status: "CONFIRMED", holdExpiresAt: null, paymentStatus: "DEBT" },
      });
      const debt = await tx.debt.create({
        data: { userId, appointmentId: appt.id, amountAgorot, reason: reason ?? "הזמנת מנהל ללא תשלום", createdById: adminId },
      });
      if (onCreated) await onCreated(tx, { appointmentId: appt.id, debtId: debt.id, amountAgorot });
      return { appointment, debt };
    });
  } catch (err) {
    await prisma.appointment.updateMany({
      where: { id: hold.id, status: "PENDING_PAYMENT" },
      data: { status: "CANCELLED", holdExpiresAt: null },
    });
    throw err;
  }
}

export { BookingError };
