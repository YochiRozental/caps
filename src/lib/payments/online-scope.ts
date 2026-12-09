import { msg } from "@/lib/booking-messages";
import type { PaymentProvider } from "@/lib/payments/provider";
import { PaymentFlowError } from "@/lib/payments/shared";

/**
 * היקף התשלום המקוון: כרטיסיות רגילות של 5, 10 ו-20 שעות (Grow דרך Make), כולן באותה תשתית רכישה אחת. נאכף בשרת
 * לפני כל פתיחת עסקה אצל ספק אמיתי, כך שאי אפשר לעקוף אותו דרך ה-API (כרטיסיית סדנאות, תשלום בכסף על הזמנה, ססיות,
 * חובות). המחיר ומספר השעות נקבעים תמיד מטבלת המחירים בשרת (RegularPricing), לעולם לא מהלקוח. התשתיות לשאר סוגי
 * הרכישה נשארות בקוד לשירותים עתידיים; ההרחבה תיעשה בשינוי מפורש של הרשימה הזו בלבד.
 * ספק הבדיקות (mock, סביבת בדיקות אוטומטיות בלבד) אינו מוגבל כדי שבדיקות התשתית הקיימות ימשיכו לרוץ.
 */
export const ONLINE_PACKAGE_SCOPE: readonly { hours: number; workshop: boolean }[] = [
  { hours: 5, workshop: false },
  { hours: 10, workshop: false },
  { hours: 20, workshop: false },
];

const isScopedProvider = (provider: Pick<PaymentProvider, "name">) => provider.name !== "mock";

export function isOnlinePackageAllowed(provider: Pick<PaymentProvider, "name">, hours: number, workshop: boolean): boolean {
  if (!isScopedProvider(provider)) return true;
  return ONLINE_PACKAGE_SCOPE.some((s) => s.hours === hours && s.workshop === workshop);
}

export function assertOnlinePackageAllowed(provider: Pick<PaymentProvider, "name">, hours: number, workshop: boolean) {
  if (!isOnlinePackageAllowed(provider, hours, workshop)) {
    throw new PaymentFlowError(
      msg("PACKAGE_NOT_AVAILABLE_ONLINE", { hours: ONLINE_PACKAGE_SCOPE.filter((s) => !s.workshop).map((s) => s.hours).join(", ") }),
      "INVALID",
    );
  }
}

/** דגל הפעלה לתשלום מקוון בכסף על הזמנה בודדת (Grow דרך Make). כבוי כברירת מחדל: רק הערך המפורש "true" מפעיל */
export const ONLINE_BOOKING_PAYMENT_FLAG = "ONLINE_BOOKING_PAYMENT_ENABLED";

export function isOnlineBookingPaymentEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[ONLINE_BOOKING_PAYMENT_FLAG] === "true";
}

/**
 * תשלום בכסף על הזמנה בודדת: מותר רק כשהדגל ONLINE_BOOKING_PAYMENT_ENABLED=true (ספק אמיתי). כל הגנות התשלום הקיימות
 * (אימות מול Make, סכום, שיוך עסקה, החזקה, התנגשויות) חלות כרגיל. בלי הדגל: הזמנה מיתרת הכרטיסייה בלבד
 */
export function assertOnlineBookingPaymentAllowed(provider: Pick<PaymentProvider, "name">, env: Record<string, string | undefined> = process.env) {
  if (isScopedProvider(provider) && !isOnlineBookingPaymentEnabled(env)) {
    throw new PaymentFlowError(msg("CASH_BOOKING_NOT_AVAILABLE"), "INVALID");
  }
}

/**
 * דגל נפרד לתשלום באשראי בהזמנת קליניקה ידנית שמנהל יוצר עבור לקוח (ממשק הניהול בלבד). כבוי כברירת מחדל: רק הערך המפורש
 * "true" מפעיל. אינו תלוי ב-ONLINE_BOOKING_PAYMENT_ENABLED ואינו פותח תשלום הזמנות ללקוחות: נתיב הלקוח ממשיך להיות
 * מוגן רק בדגל של הלקוחות. נאכף ב-startBookingPayment כשהקריאה היא של מנהל (adminPricing), כך שאין דרך לעקוף אותו מה-API.
 */
export const ONLINE_ADMIN_BOOKING_PAYMENT_FLAG = "ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED";

export function isOnlineAdminBookingPaymentEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[ONLINE_ADMIN_BOOKING_PAYMENT_FLAG] === "true";
}

export function assertAdminBookingPaymentAllowed(provider: Pick<PaymentProvider, "name">, env: Record<string, string | undefined> = process.env) {
  if (isScopedProvider(provider) && !isOnlineAdminBookingPaymentEnabled(env)) {
    throw new PaymentFlowError(msg("ADMIN_CARD_PAYMENT_OFF"), "INVALID");
  }
}

/** האם תשלום באשראי להזמנה ידנית של מנהל זמין (לממשק): ספק בדיקות תמיד, ספק אמיתי רק כשהדגל הנפרד פתוח */
export function isAdminBookingCardPaymentAvailable(provider: Pick<PaymentProvider, "name">, env: Record<string, string | undefined> = process.env): boolean {
  return !isScopedProvider(provider) || isOnlineAdminBookingPaymentEnabled(env);
}

/**
 * דגל הפעלה לרכישה מקוונת של ססיה שלמה (12 מפגשים) בעסקה אחת מול Grow דרך Make, עם פריסה לעד 3 תשלומים. נפרד מדגלי
 * הכרטיסיות וההזמנות וכבוי כברירת מחדל: רק הערך המפורש "true" מפעיל. בלעדיו ססיות נקבעות ומשולמות ע"י מנהל בלבד
 * (תשלום ידני), בדיוק כמו קודם. ספק הבדיקות (mock) אינו מוגבל, כדי שבדיקות התשתית ירוצו.
 */
export const ONLINE_SHIFT_PAYMENT_FLAG = "ONLINE_SHIFT_PAYMENT_ENABLED";

export function isOnlineShiftPaymentEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[ONLINE_SHIFT_PAYMENT_FLAG] === "true";
}

export function assertOnlineShiftPaymentAllowed(provider: Pick<PaymentProvider, "name">, env: Record<string, string | undefined> = process.env) {
  if (isScopedProvider(provider) && !isOnlineShiftPaymentEnabled(env)) {
    throw new PaymentFlowError(msg("SESSION_PURCHASE_OFFLINE"), "INVALID");
  }
}

/** האם רכישת ססיה באתר זמינה (לממשק ולנתיבים): ספק בדיקות תמיד, ספק אמיתי רק כשהדגל פתוח */
export function isOnlineShiftPurchaseAvailable(provider: Pick<PaymentProvider, "name">, env: Record<string, string | undefined> = process.env): boolean {
  return !isScopedProvider(provider) || isOnlineShiftPaymentEnabled(env);
}
