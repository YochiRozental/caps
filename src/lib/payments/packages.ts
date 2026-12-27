import { assertNotAboveShown } from "@/lib/payments/shown-amount";
import { msg } from "@/lib/booking-messages";
import { maxPaymentsForAmount } from "@/lib/payments/installments";
import { prisma } from "@/lib/prisma";
import { packageExpiry, packageMinutes } from "@/lib/payments/pricing";
import { bestDiscount, NO_DISCOUNT, type AppliedDiscount } from "@/lib/payments/promotions";
import { listPromotions } from "@/lib/payments/promotions-db";
import { getRegularPricing } from "@/lib/payments/pricing-db";
import { findActiveCard } from "@/lib/payments/catalog-db";
import { assertOnlinePackageAllowed } from "@/lib/payments/online-scope";
import { computeAdminPrice, type AdminPricingInput } from "@/lib/payments/admin-pricing";
import { writeAudit } from "@/lib/finance/audit";
import { CUSTOM_PRICING_MODE, customHoursError, customPriceError, refundHourlyAgorot } from "@/lib/payments/custom-package";
import type { PaidTransaction, PaymentProvider, VerifiedPaymentStatus } from "@/lib/payments/provider";
import { recordPaymentAnomaly } from "@/lib/payments/anomalies";
import { sendOpsAlertOnce } from "@/lib/payments/ops-alerts";
import { releaseStaleAppointmentReservation } from "@/lib/payments/trial-reservation";
import { timeStep } from "@/lib/payments/timing";
import {
  PaymentFlowError,
  audit,
  environmentOf,
  isUniqueViolation,
  lockPaymentRow,
  lockUserRow,
} from "@/lib/payments/shared";

/**
 * רכישת חבילות שעות. חבילה נוצרת אך ורק ב-finalizePackagePayment, אחרי שהסטטוס נשלף מהספק בצד השרת והסכום אומת
 * מול המחיר שננעל בפתיחה (מקטלוג הכרטיסיות). אין "חבילה ממתינה": תשלום שנכשל או לא הושלם לא יוצר יתרה.
 */

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;

export interface StartedPackagePurchase {
  paymentId: string;
  providerPaymentId?: string;
  checkoutUrl?: string;
  hours: number;
  /** כרטיסיית חדר סדנאות */
  workshop: boolean;
  amountAgorot: number;
  /** מחיר המחירון לפני הנחה, וההנחה שנכללה בסכום (הנחת התנסות לכרטיסייה ראשונה; 0 = אין) */
  listPriceAgorot: number;
  discountAgorot: number;
  status: string;
  /** הוחזרה רכישה פתוחה קיימת (אותו קישור תשלום) במקום ליצור חדשה */
  resumed?: boolean;
}

/**
 * רכישה ש"הוחלפה" (failureCode): הלקוח התחיל רכישה מחדש (או שרכישה מקבילה שולמה). ב-Grow אין דרך להשבית קישור
 * תשלום, ולכן הקישור שלה עשוי להישאר פעיל: תשלום מאומת בה מכובד (הכרטיסייה מופעלת במחיר ששולם + התראה למנהל).
 * רכישה שבוטלה בכל דרך אחרת (למשל ע"י מנהל) ממשיכה לעבור לטיפול ידני.
 */
export const SUPERSEDED_FAILURE_CODES = ["superseded_by_customer", "superseded_by_new_purchase", "superseded_after_paid"] as const;
export function isSupersededFailure(code: string | null | undefined): boolean {
  return !!code && (SUPERSEDED_FAILURE_CODES as readonly string[]).includes(code);
}

/** ספק שיודע לדווח על מצב בקשת יצירת קישור לפי מפתח, בלי פנייה לרשת (Make) */
type CreateStateProvider = PaymentProvider & {
  getCreateRequestState?(idempotencyKey: string): Promise<"none" | "pending" | "done" | "unknown">;
  findExistingPaymentRequest?(idempotencyKey: string): Promise<{ providerPaymentId: string; checkoutUrl?: string } | null>;
};

type TrialUser = { trialDiscountUsedAt: Date | null; trialDiscountReservedAppointmentId: string | null; trialDiscountReservedPaymentId: string | null };
/** הטבה אחת ללקוח: לא נוצלה, ואינה שמורה להזמנה או לרכישה אחרת */
const trialFree = (u: TrialUser, paymentId?: string) =>
  !u.trialDiscountUsedAt && !u.trialDiscountReservedAppointmentId && (!u.trialDiscountReservedPaymentId || u.trialDiscountReservedPaymentId === paymentId);

/** תצוגה בלבד: הנחת המבצע שהלקוח יקבל כרגע על כרטיסייה מהקטלוג (ההכרעה הנעולה היא ב-startPackagePurchase) */
export async function previewCardDiscount(userId: string, card: { id: string; priceAgorot: number }): Promise<AppliedDiscount> {
  await releaseStaleAppointmentReservation(userId);
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { trialDiscountUsedAt: true, trialDiscountReservedAppointmentId: true, trialDiscountReservedPaymentId: true } });
  if (!u) return NO_DISCOUNT;
  let onceAvailable = !u.trialDiscountUsedAt && !u.trialDiscountReservedAppointmentId;
  if (onceAvailable && u.trialDiscountReservedPaymentId) {
    // הטבה ששמורה לרכישה שננטשה תשוחרר בפתיחת רכישה חדשה (אחרי אימות שלא שולמה), ולכן מוצגת כזמינה
    const held = await prisma.payment.findUnique({ where: { id: u.trialDiscountReservedPaymentId }, select: { status: true } });
    if (held?.status === "SUCCEEDED") onceAvailable = false;
  }
  return bestDiscount(await listPromotions({ activeOnly: true }), { cardId: card.id }, card.priceAgorot, onceAvailable);
}

async function releaseTrialCardReservation(paymentId: string) {
  await prisma.user.updateMany({ where: { trialDiscountReservedPaymentId: paymentId }, data: { trialDiscountReservedPaymentId: null } });
}

/**
 * שחרור הטבה ששמורה לרכישה שכבר אינה פתוחה (נכשלה/בוטלה/הוחלפה), כדי שתעבור לרכישה החדשה. רכישה פתוחה (PENDING)
 * לעולם אינה מבוטלת כאן: היא ממשיכה (startPackagePurchase מחזיר אותה), וכך ההטבה נשארת על הרכישה הפתוחה היחידה.
 */
async function releaseStaleTrialReservation(userId: string, currentKey: string) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { trialDiscountReservedPaymentId: true } });
  if (!u?.trialDiscountReservedPaymentId) return;
  const held = await prisma.payment.findUnique({ where: { id: u.trialDiscountReservedPaymentId } });
  if (!held || held.idempotencyKey === currentKey) return;
  if (held.status === "SUCCEEDED" || held.status === "PENDING") return;
  await releaseTrialCardReservation(held.id);
}

/** רכישת מחירון שכבר נפתחה (אותו מפתח, או ממתינה לאותה כרטיסייה): השעות והמחיר שלה */
async function lockedPurchase(userId: string, idempotencyKey: string, hours: number, workshop: boolean) {
  const p = await prisma.payment.findFirst({
    where: { userId, purpose: "PACKAGE", packageHours: hours, packageWorkshop: workshop, OR: [{ idempotencyKey }, { status: "PENDING" }] },
    orderBy: { createdAt: "desc" },
  });
  return !p || p.adminPricingMode === CUSTOM_PRICING_MODE ? undefined : { hours, priceAgorot: p.amountAgorot + p.discountAgorot };
}

/**
 * פותח רכישת חבילה. המחיר נקבע בשרת מקטלוג הכרטיסיות לפי מספר השעות והסוג בלבד (שום סכום מהלקוח).
 * clientKey: מפתח אקראי שהלקוח יוצר פעם אחת לכל "כוונת רכישה". אותו מפתח (לחיצה כפולה, רענון) מחזיר את אותו תשלום;
 * רכישה נוספת מכוונת של אותה חבילה משתמשת במפתח חדש.
 */
export async function startPackagePurchase(params: {
  userId: string;
  hours: number;
  /** כרטיסיית חדר סדנאות (מחיר נפרד, ומנוצלת רק להזמנות בחדר סדנאות). ברירת מחדל: כרטיסייה רגילה */
  workshop?: boolean;
  clientKey: string;
  provider: PaymentProvider;
  /**
   * מנהל שפותח רכישה באשראי עבור לקוח (ממשק הניהול בלבד; הנתיב של הלקוח לא מעביר). המחיר הסופי מחושב כאן מהמחירון לפי
   * תמחור המנהל, ומחליף את הנחת ההתנסות. expectedFinalAgorot = הסכום שהמנהל ראה. customPriceAgorot = כרטיסייה מותאמת
   * אישית: hours ומחיר שהמנהל קבע, לא מהמחירון (ולא כפופה להיקף הרכישה העצמאית)
   */
  admin?: { adminId: string; pricing: AdminPricingInput; expectedFinalAgorot: unknown; customPriceAgorot?: number };
  /** הסכום שהלקוח ראה לפני שאישר (כולל הנחת התנסות). לא פותחים חיוב בסכום גבוה ממנו */
  expectedAmountAgorot?: number;
}): Promise<StartedPackagePurchase> {
  const { userId, hours, clientKey, provider, workshop = false, admin, expectedAmountAgorot } = params;

  const user = await timeStep("db.user", () => prisma.user.findUnique({ where: { id: userId }, select: { role: true, status: true, adultDeclaredAt: true } }));
  if (!user) throw new PaymentFlowError(msg("USER_NOT_FOUND"), "NOT_FOUND");
  // התפקיד והסטטוס נבדקים מול המסד ולא מול ה-session
  if (user.role !== "CLIENT" || user.status !== "APPROVED") {
    throw new PaymentFlowError(msg(user.role !== "CLIENT" ? "CLIENT_ONLY" : "NOT_APPROVED"), "FORBIDDEN");
  }
  // הצהרת 18+ נדרשת לפני רכישה חדשה (גם ממשתמש ותיק שטרם הצהיר). נאכף בשרת
  if (!user.adultDeclaredAt) throw new PaymentFlowError(msg("ADULT_DECLARATION_REQUIRED"), "FORBIDDEN");
  const customPrice = admin?.customPriceAgorot;
  const custom = customPrice !== undefined;
  if (custom) {
    const error = customHoursError(hours) ?? customPriceError(customPrice) ?? (customPrice === 0 ? "אין תשלום באשראי על כרטיסיית מתנה" : null);
    if (error) throw new PaymentFlowError(error, "INVALID");
    assertOnlinePackageAllowed(provider, workshop);
  }
  if (!CLIENT_KEY.test(clientKey)) throw new PaymentFlowError(msg("BAD_REQUEST"), "INVALID");
  const idempotencyKey = `package:${userId}:${clientKey}`;
  const card = custom ? undefined : await timeStep("db.catalog", () => findActiveCard(hours, workshop));
  // כרטיסייה שהושבתה או שונתה אחרי שהרכישה נפתחה: הרכישה שבתהליך ממשיכה בשעות ובמחיר שננעלו בה
  const locked = custom || card ? undefined : await lockedPurchase(userId, idempotencyKey, hours, workshop);
  const option = custom ? { hours, priceAgorot: customPrice } : (card ?? locked);
  if (!option) throw new PaymentFlowError(msg("PACKAGE_UNKNOWN"), "INVALID");
  if (!custom) assertOnlinePackageAllowed(provider, workshop);

  const priced = admin && admin.pricing.mode !== "REGULAR" ? computeAdminPrice(option.priceAgorot, admin.pricing) : null;
  // תמחור מנהל לא מצטבר עם מבצעים; רכישה שמנהל פותח במחיר רגיל אינה מקבלת מבצע (כמו הפעלה ידנית)
  const offerCard = !admin && !workshop ? card : undefined;
  const listOrPriced = priced ? priced.finalAgorot : option.priceAgorot;
  if (admin && admin.expectedFinalAgorot !== listOrPriced) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
  if (offerCard) {
    await releaseStaleTrialReservation(userId, idempotencyKey);
    await releaseStaleAppointmentReservation(userId);
  }
  let payment;
  try {
    payment = await timeStep("db.payment", () =>
      prisma.$transaction(async (tx) => {
        const replay = await tx.payment.findUnique({ where: { idempotencyKey } });
        if (replay) return replay;
        // רכישה פתוחה אחת לכל לקוח: נעילת שורת הלקוח מסדרת בקשות מקבילות (מפתחות שונים, לשוניות, מכשירים). רכישה
        // פתוחה לאותה כרטיסייה מוחזרת כמו שהיא (אותו קישור, בלי פנייה חדשה ל-Make); לכרטיסייה אחרת - חסימה מפורשת
        await lockUserRow(tx, userId);
        const open = await tx.payment.findFirst({ where: { userId, purpose: "PACKAGE", status: "PENDING" }, orderBy: { createdAt: "desc" } });
        if (open) {
          // רכישה מותאמת אישית שמנהל פתח אינה "אותה כרטיסייה" כמו זו שבמחירון, גם כשמספר השעות זהה
          const samePrice = admin ? open.amountAgorot === listOrPriced : open.adminPricingMode !== CUSTOM_PRICING_MODE;
          if (open.packageHours === option.hours && open.packageWorkshop === workshop && samePrice) return open;
          throw new PaymentFlowError(msg("PACKAGE_PURCHASE_OPEN"), "PURCHASE_OPEN");
        }
        // אין רכישה להמשיך: כרטיסייה שאינה בקטלוג לא נפתחת מחדש
        if (!custom && !card) throw new PaymentFlowError(msg("PACKAGE_UNKNOWN"), "INVALID");
        // ההכרעה על הנחת ההתנסות נעשית תחת אותה נעילה: שתי רכישות מקבילות לא יקבלו שתיהן את ההטבה
        let discount = NO_DISCOUNT;
        if (offerCard) {
          const u = await tx.user.findUniqueOrThrow({ where: { id: userId } });
          discount = bestDiscount(await listPromotions({ activeOnly: true, db: tx }), { cardId: offerCard.id }, option.priceAgorot, trialFree(u));
        }
        const { discountAgorot } = discount;
        // נזרק לפני יצירת התשלום: לא נשארת רכישה פתוחה בסכום שהלקוח לא אישר
        assertNotAboveShown(listOrPriced - discountAgorot, expectedAmountAgorot);
        const created = await tx.payment.create({
          data: {
            userId,
            purpose: "PACKAGE",
            packageHours: option.hours,
            packageWorkshop: workshop,
            amountAgorot: listOrPriced - discountAgorot,
            ...discount,
            ...(priced
              ? { adminPricingMode: priced.mode, adminListPriceAgorot: priced.listAgorot, adminDiscountAgorot: priced.discountAgorot, adminDiscountBp: priced.discountBp, adminPricedById: admin!.adminId }
              : custom
                ? { adminPricingMode: CUSTOM_PRICING_MODE, adminListPriceAgorot: option.priceAgorot, adminPricedById: admin!.adminId }
                : {}),
            status: "PENDING",
            environment: environmentOf(provider),
            provider: provider.name,
            idempotencyKey,
          },
        });
        if (discount.discountOnce) await tx.user.update({ where: { id: userId }, data: { trialDiscountReservedPaymentId: created.id } });
        if (admin) await writeAudit(tx, { action: "PACKAGE_CARD_OPENED_BY_ADMIN", adminId: admin.adminId, userId, entityType: "Payment", entityId: created.id, paymentId: created.id, outcome: "ok", after: { hours: option.hours, workshop, amountAgorot: created.amountAgorot, listPriceAgorot: option.priceAgorot, ...(custom ? { custom: true } : {}) } });
        return created;
      })
    );
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    payment = await prisma.payment.findUniqueOrThrow({ where: { idempotencyKey } });
  }
  // אותו מפתח לרכישה אחרת (משתמש/סוג/שעות שונים) נדחה, גם כשהתשלום הקיים נמצא בתוך הטרנזקציה
  if (payment.userId !== userId || payment.purpose !== "PACKAGE" || payment.packageHours !== option.hours || payment.packageWorkshop !== workshop) {
    throw new PaymentFlowError(msg("REQUEST_ALREADY_USED"), "CONFLICT");
  }
  // רכישה קיימת שממשיכים אותה
  if (payment.status === "PENDING") assertNotAboveShown(payment.amountAgorot, expectedAmountAgorot);

  if (payment.status !== "PENDING") {
    return {
      paymentId: payment.id,
      providerPaymentId: payment.providerPaymentId ?? undefined,
      hours: option.hours,
      workshop,
      amountAgorot: payment.amountAgorot,
      listPriceAgorot: payment.amountAgorot + payment.discountAgorot,
      discountAgorot: payment.discountAgorot,
      status: payment.status,
    };
  }

  const resumed = payment.idempotencyKey !== idempotencyKey;
  // בקשה קודמת ל-Make נשלחה ולא התקבלה תשובה: ייתכן שנוצר קישור. לא יוצרים קישור נוסף ולא מנחשים - בירור מנהל
  const stateProvider = provider as CreateStateProvider;
  if (!payment.providerPaymentId && stateProvider.getCreateRequestState && (await stateProvider.getCreateRequestState(payment.idempotencyKey)) === "unknown") {
    await sendOpsAlertOnce({ kind: "LINK_UNKNOWN", paymentId: payment.id, environment: provider.environment, amountAgorot: payment.amountAgorot });
    throw new PaymentFlowError(msg("PAYMENT_STATE_UNKNOWN"), "LINK_UNKNOWN");
  }

  // אידמפוטנטי מול הספק לפי אותו מפתח: קריסה לפני שמירת המזהה לא תיצור תשלום שני, ורכישה שממשיכים מחזירה את
  // הקישור הקיים (Make: לפי התפיסה השמורה, בלי פנייה לרשת)
  const requestInput = {
    amountAgorot: payment.amountAgorot,
    currency: "ILS" as const,
    description: `רכישת חבילת ${option.hours} שעות${workshop ? " (חדר סדנאות)" : ""}`,
    idempotencyKey: payment.idempotencyKey,
    customerRef: userId,
    metadata: { packageHours: String(option.hours), paymentId: payment.id, maxPayments: String(maxPaymentsForAmount(payment.amountAgorot)), ...(workshop ? { packageWorkshop: "true" } : {}) } as Record<string, string>,
  };
  const request = await timeStep("provider", () => provider.createPaymentRequest(requestInput));
  if (!payment.providerPaymentId) {
    const paymentId = payment.id;
    await timeStep("db.save", async () => {
      await prisma.payment.updateMany({
        where: { id: paymentId, providerPaymentId: null },
        data: { providerPaymentId: request.providerPaymentId },
      });
      await audit(paymentId, "create", "ok");
    });
  }
  return {
    paymentId: payment.id,
    providerPaymentId: request.providerPaymentId,
    checkoutUrl: request.checkoutUrl,
    hours: option.hours,
    workshop,
    amountAgorot: payment.amountAgorot,
    listPriceAgorot: payment.amountAgorot + payment.discountAgorot,
    discountAgorot: payment.discountAgorot,
    status: payment.status,
    ...(resumed ? { resumed: true } : {}),
  };
}

export type PackageFinalizeOutcome =
  | "PACKAGE_ACTIVATED"
  | "ALREADY_ACTIVATED"
  | "PENDING"
  | "PAYMENT_FAILED"
  | "PAYMENT_CANCELLED"
  | "AMOUNT_MISMATCH"
  /** תשלום שדורש בדיקה ידנית (שולם אחרי ביטול, או נמצאה עסקת החזר): החבילה לא הופעלה, החריגה תועדה והנהלה קיבלה התראה */
  | "PAYMENT_REVIEW";

/**
 * ההחלטה מה לעשות בתשובת אימות מהספק, לפי המצב השמור של הרכישה. פונקציה טהורה (בלי מסד), כדי שכל צירוף ייבדק.
 *
 *  - עסקת החזר אצל הספק (קוד 6 ב-Grow, או סכום שהוחזר): לעולם לא מפעילים אוטומטית, גם אם יש בקישור עסקה ששולמה
 *    (הצלחה היסטורית של עסקה שהוחזרה אינה הוכחת תשלום). חריגה לטיפול ידני (REVIEW_REFUNDED).
 *  - רכישה שבוטלה (CANCELLED) לעולם אינה מופעלת אוטומטית. אם התברר ששולמה: חריגה לטיפול ידני (REVIEW).
 *  - רכישה שנכשלה (FAILED) אינה סגורה לצמיתות: אם התברר שבסוף שולמה בסכום הנכון, היא מופעלת. (כישלון של ניסיון
 *    אחד אינו סופי, כי קישור התשלום נשאר פתוח לניסיון נוסף)
 *  - יותר מעסקה אחת ששולמה: מפעילים פעם אחת בלבד ומתעדים חריגה (MULTIPLE_PAID).
 *  - סכום שאינו תואם לעולם אינו מופעל.
 */
export type PackageVerificationDecision =
  | { action: "ACTIVATE"; multiplePaid: boolean; honorSuperseded?: boolean }
  | { action: "REVIEW_PAID_AFTER_CANCEL" }
  | { action: "REVIEW_REFUNDED" }
  | { action: "MARK"; status: "FAILED" | "CANCELLED"; failureCode?: string }
  | { action: "RETURN"; outcome: "PENDING" | "PAYMENT_FAILED" | "PAYMENT_CANCELLED" | "AMOUNT_MISMATCH" };

export function decidePackageVerification(
  paymentStatus: "PENDING" | "FAILED" | "CANCELLED",
  expectedAgorot: number,
  verified: Pick<VerifiedPaymentStatus, "status" | "amountAgorot" | "failureCode" | "paidTransactions" | "refundObserved"> & {
    refundedAgorot?: number;
  },
  /** הרכישה בוטלה כי הלקוח החליף אותה (הקישור עשוי להישאר פעיל): תשלום מאומת בסכום הנכון מכובד */
  opts: { superseded?: boolean } = {}
): PackageVerificationDecision {
  if (verified.refundObserved || (verified.refundedAgorot ?? 0) > 0) return { action: "REVIEW_REFUNDED" };
  const keep = (): PackageVerificationDecision => ({
    action: "RETURN",
    outcome: paymentStatus === "FAILED" ? "PAYMENT_FAILED" : paymentStatus === "CANCELLED" ? "PAYMENT_CANCELLED" : "PENDING",
  });
  if (verified.status === "SUCCEEDED") {
    if (paymentStatus === "CANCELLED") {
      if (opts.superseded && verified.amountAgorot === expectedAgorot) {
        return { action: "ACTIVATE", multiplePaid: (verified.paidTransactions?.length ?? 1) > 1, honorSuperseded: true };
      }
      return { action: "REVIEW_PAID_AFTER_CANCEL" };
    }
    if (verified.amountAgorot !== expectedAgorot) return { action: "RETURN", outcome: "AMOUNT_MISMATCH" };
    return { action: "ACTIVATE", multiplePaid: (verified.paidTransactions?.length ?? 1) > 1 };
  }
  if (paymentStatus !== "PENDING") return keep();
  if (verified.amountAgorot !== expectedAgorot) return { action: "RETURN", outcome: "AMOUNT_MISMATCH" };
  if (verified.status === "FAILED" || verified.status === "CANCELLED") {
    return { action: "MARK", status: verified.status, failureCode: verified.failureCode };
  }
  return keep();
}

export interface PackageFinalizeResult {
  outcome: PackageFinalizeOutcome;
  paymentId: string;
  packageId?: string;
}

/**
 * מאמת תשלום רכישה מול הספק ומפעיל את החבילה. אידמפוטנטי ובטוח להרצה מקבילית: HoursPackage.paymentId ייחודי,
 * ושורת התשלום נעולה, ולכן אותו תשלום לא ייצור שתי חבילות.
 */
export async function finalizePackagePayment(params: {
  paymentId: string;
  provider: PaymentProvider;
  now?: Date;
  /**
   * בדיקה חוזרת גם אחרי שהחבילה כבר הופעלה, כדי לזהות חיוב נוסף על אותה רכישה (חריגה בלבד, לעולם לא זיכוי נוסף).
   * מופעלת מהתראת שרת של הספק: כל התראה עשויה לבשר על עסקה חדשה
   */
  recheck?: boolean;
  /** נקודת הזרקה לבדיקות בלבד */
  beforeApply?: () => Promise<void>;
}): Promise<PackageFinalizeResult> {
  const { paymentId, provider, now = new Date(), recheck = false, beforeApply } = params;

  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { hoursPackage: true } });
  if (!payment || payment.purpose !== "PACKAGE") throw new PaymentFlowError(msg("PAYMENT_NOT_FOUND"), "NOT_FOUND");
  if (payment.provider !== provider.name || payment.environment !== environmentOf(provider)) {
    throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
  }
  const result = (outcome: PackageFinalizeOutcome, packageId?: string): PackageFinalizeResult => ({
    outcome,
    paymentId: payment.id,
    packageId,
  });

  // המחיר נעול כבר ב-startPackagePurchase (payment.amountAgorot), ואינו נבדק כאן מחדש מול הקטלוג החי: הקטלוג
  // ניתן לעריכת מנהל בכל רגע, ותשלום שנפתח לפני שינוי מחיר חייב להמשיך ולהתממש באותו סכום שהלקוח אישר ושהספק
  // בפועל חייב (ראו ההשוואה ל-verified.amountAgorot להלן) — לא להיפסל רק בגלל שהמחיר בקטלוג כבר השתנה.
  // sanity קבוע: hours/amount חיוביים (payment.amountAgorot/packageHours נקבעים ע"י השרת בלבד ב-startPackagePurchase
  // ואינם ניתנים לשינוי אחרי כן, ולכן אינם יכולים "להידרדר" מהקטלוג)
  const hours = payment.packageHours;
  if (!hours || !Number.isInteger(payment.amountAgorot) || payment.amountAgorot <= 0) return result("AMOUNT_MISMATCH");

  const verify = async () => {
    const verified = await provider.getPaymentStatus(payment.providerPaymentId!);
    if (verified.providerPaymentId !== payment.providerPaymentId) {
      throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
    }
    return verified;
  };
  const paidOf = (v: VerifiedPaymentStatus): PaidTransaction[] => v.paidTransactions ?? [];
  const refundsOf = (v: VerifiedPaymentStatus): PaidTransaction[] =>
    v.refundTransactions?.length ? v.refundTransactions : [{ transactionId: "refund", amountAgorot: v.refundedAgorot }];
  const flag = async (kind: "MULTIPLE_PAID" | "PAID_AFTER_CANCEL" | "REFUNDED", transactions: PaidTransaction[]) => {
    const { created } = await recordPaymentAnomaly({ paymentId: payment.id, kind, transactions, environment: provider.environment, now });
    if (created) await audit(payment.id, "status", "error", `anomaly_${kind.toLowerCase()}`);
  };

  if (payment.hoursPackage) {
    // החבילה כבר הופעלה ולעולם לא תזוכה שוב. בהתראת ספק בודקים רק אם נוסף חיוב על אותה רכישה, כדי לסמן אותו לטיפול
    if (recheck && payment.providerPaymentId) {
      const verified = await verify();
      if (verified.status === "SUCCEEDED" && paidOf(verified).length > 1) await flag("MULTIPLE_PAID", paidOf(verified));
      // החזר אצל הספק על חבילה שכבר הופעלה: השעות לא יורדות אוטומטית, מסמנים לטיפול. החזר שהמערכת עצמה ביצעה (שורת
      // Refund במסד) אינו חריגה
      if ((verified.refundObserved || verified.refundedAgorot > 0) && (await prisma.refund.count({ where: { paymentId: payment.id } })) === 0) {
        await flag("REFUNDED", refundsOf(verified));
      }
    }
    return result("ALREADY_ACTIVATED", payment.hoursPackage.id);
  }
  if (!payment.providerPaymentId) return result("PENDING");

  // גם רכישה שנכשלה או בוטלה נבדקת שוב מול הספק: רכישה שנכשלה עשויה להיות משולמת בניסיון נוסף באותו קישור, ותשלום
  // על רכישה שבוטלה חייב להתגלות ולהיות מסומן לטיפול (בלי הפעלה אוטומטית)
  // העסקאות ששולמו לפי האימות הזה (ריק כשהספק אינו מדווח עליהן), והאם יש יותר מאחת
  let verifiedPaid: PaidTransaction[] = [];
  let multiplePaid = false;
  if (payment.status !== "SUCCEEDED") {
    const verified = await verify();
    const decision = decidePackageVerification(payment.status, payment.amountAgorot, verified, {
      superseded: payment.status === "CANCELLED" && isSupersededFailure(payment.failureCode),
    });
    switch (decision.action) {
      case "REVIEW_REFUNDED":
        await flag("REFUNDED", refundsOf(verified));
        return result("PAYMENT_REVIEW");
      case "REVIEW_PAID_AFTER_CANCEL": {
        const paid = paidOf(verified);
        await flag("PAID_AFTER_CANCEL", paid.length > 0 ? paid : [{ transactionId: "unknown", amountAgorot: verified.amountAgorot }]);
        return result("PAYMENT_REVIEW");
      }
      case "MARK":
        await prisma.payment.updateMany({
          where: { id: payment.id, status: "PENDING" },
          data: { status: decision.status, failureCode: decision.failureCode ?? null },
        });
        await audit(payment.id, "status", "ok", decision.status.toLowerCase());
        // רכישה שנכשלה/בוטלה אינה "מבזבזת" את הטבת ההתנסות
        if (payment.discountAgorot > 0) await releaseTrialCardReservation(payment.id);
        return result(decision.status === "FAILED" ? "PAYMENT_FAILED" : "PAYMENT_CANCELLED");
      case "RETURN":
        if (decision.outcome === "AMOUNT_MISMATCH") await audit(payment.id, "status", "error", "amount_mismatch");
        return result(decision.outcome);
      case "ACTIVATE":
        if (payment.status === "FAILED") await audit(payment.id, "status", "ok", "late_success_after_failure");
        verifiedPaid = paidOf(verified);
        multiplePaid = decision.multiplePaid;
        break;
    }
  }

  await beforeApply?.();

  // snapshot של מחיר השעה הרגילה (לפי סוג החלל) במועד הרכישה, לחישוב החזר עתידי על ניצול חלקי
  const pricingNow = await getRegularPricing();
  const hourlySnapshot = refundHourlyAgorot(payment.packageWorkshop ? pricingNow.workshopHourlyAgorot : pricingNow.hourlyAgorot, payment.amountAgorot, hours);

  try {
    const pkg = await prisma.$transaction(async (tx) => {
      await lockPaymentRow(tx, payment.id);
      const existing = await tx.hoursPackage.findUnique({ where: { paymentId: payment.id } });
      if (existing) return { id: existing.id, created: false };
      // תחת נעילת השורה: רכישה שבוטלה בינתיים לעולם לא מופעלת אוטומטית - חוץ מרכישה שהלקוח החליף (הקישור שלה עשוי
      // להישאר פעיל ב-Grow), שבה תשלום מאומת מכובד
      const current = await tx.payment.findUniqueOrThrow({ where: { id: payment.id }, select: { status: true, failureCode: true } });
      if (current.status === "CANCELLED" && !isSupersededFailure(current.failureCode)) return null;
      const honored = current.status === "CANCELLED";
      const trialAlreadyUsed =
        payment.discountAgorot > 0 &&
        payment.discountOnce &&
        !!(await tx.user.findUniqueOrThrow({ where: { id: payment.userId }, select: { trialDiscountUsedAt: true } })).trialDiscountUsedAt;

      await tx.payment.updateMany({
        where: { id: payment.id, status: { not: "SUCCEEDED" } },
        data: { status: "SUCCEEDED", paidAt: now, failureCode: null },
      });
      const created = await tx.hoursPackage.create({
        data: {
          userId: payment.userId,
          hours,
          workshop: payment.packageWorkshop,
          pricePaidAgorot: payment.amountAgorot,
          minutesTotal: packageMinutes(hours),
          minutesRemaining: packageMinutes(hours),
          purchasedAt: now,
          expiresAt: packageExpiry(now),
          paymentId: payment.id,
          regularHourlyAgorotAtPurchase: hourlySnapshot,
        },
      });
      if (payment.discountAgorot > 0 && payment.discountOnce) {
        // ההנחה נכללה בסכום ששולם בפועל: ההטבה מקובעת כמנוצלת (פעם אחת, לעולם לא מתאפסת)
        await tx.user.updateMany({ where: { id: payment.userId, trialDiscountUsedAt: null }, data: { trialDiscountUsedAt: now } });
        await tx.user.updateMany({ where: { id: payment.userId, trialDiscountReservedPaymentId: payment.id }, data: { trialDiscountReservedPaymentId: null } });
      }
      return { id: created.id, created: true, honored, trialAlreadyUsed };
    });
    if (!pkg) {
      await flag("PAID_AFTER_CANCEL", verifiedPaid.length > 0 ? verifiedPaid : [{ transactionId: "unknown", amountAgorot: payment.amountAgorot }]);
      return result("PAYMENT_REVIEW");
    }
    if (pkg.created) {
      await audit(payment.id, "status", "ok", pkg.honored ? "package_activated_superseded_link" : "package_activated");
      if (pkg.honored || pkg.trialAlreadyUsed) await afterSecondaryActivation(payment, provider, now, !!pkg.trialAlreadyUsed);
    }
    if (multiplePaid) await flag("MULTIPLE_PAID", verifiedPaid);
    return result(pkg.created ? "PACKAGE_ACTIVATED" : "ALREADY_ACTIVATED", pkg.id);
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const existing = await prisma.hoursPackage.findUniqueOrThrow({ where: { paymentId: payment.id } });
    if (multiplePaid) await flag("MULTIPLE_PAID", verifiedPaid);
    return result("ALREADY_ACTIVATED", existing.id);
  }
}

// ───────────────────────────── רכישה פתוחה אחת, התחלה מחדש וקישורים שהוחלפו ─────────────────────────────

/**
 * אחרי הפעלה של תשלום "משני" (בקישור שהוחלף, או תשלום נוסף עם הנחת התנסות): התראה אחת למנהל, ובדיקה (best-effort)
 * של רכישות פתוחות אחרות של הלקוח - כדי שלא יתבקש לשלם שוב. רכישה פתוחה שהספק מאשר שלא שולמה מסומנת "הוחלפה" (תשלום
 * מאוחר בה עדיין יכובד); שולמה - מופעלת כרגיל. כשל כאן לעולם אינו פוגע בהפעלה שכבר בוצעה. אין החזרים אוטומטיים.
 */
async function afterSecondaryActivation(
  payment: { id: string; userId: string; amountAgorot: number },
  provider: PaymentProvider,
  now: Date,
  doubleTrial: boolean
) {
  const others = await prisma.payment
    .findMany({
      where: { userId: payment.userId, purpose: "PACKAGE", status: "PENDING", id: { not: payment.id } },
      select: { id: true, providerPaymentId: true, discountAgorot: true },
    })
    .catch(() => []);
  await sendOpsAlertOnce({
    kind: doubleTrial ? "SUPERSEDED_PAID_DOUBLE_TRIAL" : "SUPERSEDED_PAID",
    paymentId: payment.id,
    environment: provider.environment,
    amountAgorot: payment.amountAgorot,
    relatedPaymentIds: others.map((o) => o.id),
    now,
  });
  for (const o of others) {
    try {
      if (!o.providerPaymentId) continue;
      const verified = await provider.getPaymentStatus(o.providerPaymentId);
      if (verified.status === "SUCCEEDED") {
        await finalizePackagePayment({ paymentId: o.id, provider, now });
        continue;
      }
      if (verified.status !== "PENDING" || verified.refundObserved) continue;
      const { count } = await prisma.payment.updateMany({
        where: { id: o.id, status: "PENDING" },
        data: { status: "CANCELLED", failureCode: "superseded_after_paid" },
      });
      if (count === 1) {
        await audit(o.id, "cancel", "ok", "superseded_after_paid");
        if (o.discountAgorot > 0) await releaseTrialCardReservation(o.id);
      }
    } catch {
      // לא מכריעים כשהאימות לא זמין: הרכישה נשארת פתוחה, והלקוח יראה אותה כרגיל
    }
  }
}

export interface RestartResult {
  /** הרכישה הקודמת אינה פתוחה עוד, ואפשר לפתוח רכישה חדשה */
  restarted: boolean;
  /** תוצאת האימות של הרכישה הקודמת (למשל PACKAGE_ACTIVATED אם התברר ששולמה) */
  outcome: PackageFinalizeOutcome;
}

/**
 * "התחלת רכישה מחדש": מותר רק אחרי שהספק אישר שהרכישה הפתוחה לא שולמה. כשל טכני באימות, תשובה לא חד-משמעית או
 * מצב קישור לא ידוע - אינם נחשבים "לא שולם": הפעולה נדחית ושום דבר לא מסומן. הקישור הקודם עשוי להישאר פעיל ב-Grow,
 * ולכן הרכישה מסומנת "הוחלפה" (לא נמחקת), ותשלום מאוחר בה יכובד. ההטבה (אם הייתה) עוברת לרכישה החדשה.
 * פועל רק על רכישה של המשתמש עצמו (אחרת "לא נמצא").
 */
export async function restartPackagePurchase(params: {
  userId: string;
  paymentId: string;
  provider: PaymentProvider;
  now?: Date;
}): Promise<RestartResult> {
  const { userId, paymentId, now = new Date() } = params;
  const provider = params.provider as CreateStateProvider;
  const payment = await prisma.payment.findFirst({ where: { id: paymentId, userId, purpose: "PACKAGE" } });
  if (!payment) throw new PaymentFlowError(msg("PURCHASE_NOT_FOUND"), "NOT_FOUND");
  if (payment.status === "CANCELLED") return { restarted: true, outcome: "PAYMENT_CANCELLED" };
  if (payment.status !== "PENDING") {
    const r = await finalizePackagePayment({ paymentId, provider, now });
    return { restarted: r.outcome === "PAYMENT_FAILED", outcome: r.outcome };
  }

  if (!payment.providerPaymentId) {
    const state = provider.getCreateRequestState ? await provider.getCreateRequestState(payment.idempotencyKey) : "unknown";
    if (state === "pending" || state === "none") {
      throw new PaymentFlowError(msg("PAYMENT_IN_PROGRESS"), "CONFLICT");
    }
    const existing =
      state === "done" && provider.findExistingPaymentRequest ? await provider.findExistingPaymentRequest(payment.idempotencyKey) : null;
    if (!existing) {
      await sendOpsAlertOnce({ kind: "LINK_UNKNOWN", paymentId: payment.id, environment: provider.environment, amountAgorot: payment.amountAgorot, now });
      throw new PaymentFlowError(msg("PAYMENT_STATE_UNKNOWN"), "LINK_UNKNOWN");
    }
    await prisma.payment.updateMany({ where: { id: payment.id, providerPaymentId: null }, data: { providerPaymentId: existing.providerPaymentId } });
  }

  // אימות מול הספק (תקלה זמנית נזרקת הלאה, ושום דבר לא מסומן). רק PENDING מאומת מאפשר החלפה
  const verified = await finalizePackagePayment({ paymentId, provider, now });
  if (verified.outcome !== "PENDING") return { restarted: verified.outcome === "PAYMENT_FAILED", outcome: verified.outcome };

  // בלי נעילת שורת הלקוח: ההפעלה (Webhook) נועלת את התשלום ורק אז את הלקוח (יצירת הכרטיסייה), וסדר הפוך כאן יוצר deadlock
  const replaced = await prisma.$transaction(async (tx) => {
    await lockPaymentRow(tx, paymentId);
    const { count } = await tx.payment.updateMany({
      where: { id: paymentId, status: "PENDING" },
      data: { status: "CANCELLED", failureCode: "superseded_by_customer" },
    });
    return count === 1;
  });
  if (!replaced) {
    // בינתיים התקבל אישור (למשל התראה מ-Grow): מחזירים את המצב העדכני
    const r = await finalizePackagePayment({ paymentId, provider, now });
    return { restarted: false, outcome: r.outcome };
  }
  await audit(paymentId, "cancel", "ok", "superseded_by_customer");
  if (payment.discountAgorot > 0) await releaseTrialCardReservation(paymentId);
  return { restarted: true, outcome: "PAYMENT_CANCELLED" };
}

/** הרכישה הפתוחה של הלקוח (אם יש), כולל קישור התשלום הקיים כשהספק יודע אותו בלי פנייה לרשת */
export async function getOpenPackagePurchase(userId: string, provider: PaymentProvider) {
  const p = await prisma.payment.findFirst({
    where: { userId, purpose: "PACKAGE", status: "PENDING", provider: provider.name, environment: environmentOf(provider) },
    orderBy: { createdAt: "desc" },
  });
  if (!p) return null;
  const sp = provider as CreateStateProvider;
  const existing = sp.findExistingPaymentRequest ? await sp.findExistingPaymentRequest(p.idempotencyKey).catch(() => null) : null;
  return {
    paymentId: p.id,
    hours: p.packageHours ?? 0,
    workshop: p.packageWorkshop,
    amountAgorot: p.amountAgorot,
    discountAgorot: p.discountAgorot,
    createdAt: p.createdAt.toISOString(),
    checkoutUrl: existing?.checkoutUrl ?? null,
  };
}

// ───────────────────────────── בקשת ביטול חבילה ─────────────────────────────

const MAX_CANCELLATION_REASON = 500;

/**
 * לקוח מגיש בקשה לבטל חבילה. הבקשה אינה מבטלת את החבילה, אינה מנכה יתרה ואינה מבצעת החזר: היא נרשמת לטיפול מנהל
 * (שלב H) בהתאם למדיניות ולדין. לכל חבילה לכל היותר בקשה פתוחה אחת (אינדקס ייחודי חלקי במסד, בטוח גם במקביל).
 * הבקשה נרשמת על שם המשתמש המחובר בלבד ורק לחבילה שבבעלותו.
 */
export async function requestPackageCancellation(params: {
  userId: string;
  packageId: string;
  reason?: string;
  now?: Date;
}) {
  const { userId, packageId, now = new Date() } = params;
  const reason = params.reason?.trim().slice(0, MAX_CANCELLATION_REASON) || null;

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
  if (user?.role !== "CLIENT") throw new PaymentFlowError("רק לקוח רשאי להגיש בקשה", "FORBIDDEN");

  // מסתירים קיום חבילה של אחרים
  const pkg = await prisma.hoursPackage.findFirst({ where: { id: packageId, userId } });
  if (!pkg) throw new PaymentFlowError("החבילה לא נמצאה", "NOT_FOUND");
  if (pkg.expiresAt.getTime() <= now.getTime() || pkg.minutesRemaining <= 0) {
    throw new PaymentFlowError("ניתן להגיש בקשת ביטול רק לחבילה פעילה שנותרה בה יתרה", "INVALID");
  }
  const approved = await prisma.packageCancellationRequest.count({ where: { packageId, status: "APPROVED" } });
  if (approved > 0) throw new PaymentFlowError("בקשת הביטול לחבילה זו כבר אושרה", "CONFLICT");

  try {
    const request = await prisma.packageCancellationRequest.create({ data: { packageId, userId, reason } });
    return { id: request.id, status: request.status, createdAt: request.createdAt };
  } catch (err) {
    if (isUniqueViolation(err)) throw new PaymentFlowError("כבר קיימת בקשת ביטול פתוחה לחבילה זו", "CONFLICT");
    throw err;
  }
}
