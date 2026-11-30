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
    throw new PaymentFlowError("בשלב זה ניתן לרכוש באתר כרטיסייה רגילה של 5, 10 או 20 שעות בלבד", "INVALID");
  }
}

/** תשלום בכסף על הזמנה בודדת אינו חלק מהיקף התשלום המקוון: הזמנה משולמת מיתרת הכרטיסייה (או חוב באישור מנהל) */
export function assertOnlineBookingPaymentAllowed(provider: Pick<PaymentProvider, "name">) {
  if (isScopedProvider(provider)) {
    throw new PaymentFlowError("בשלב זה תשלום מקוון זמין רק לרכישת כרטיסייה. ניתן להזמין מיתרת הכרטיסייה", "INVALID");
  }
}
