import type { PaymentProvider } from "@/lib/payments/provider";
import { PaymentFlowError } from "@/lib/payments/shared";

/**
 * היקף התשלום המקוון בהשקה: כרטיסייה רגילה של 5 שעות בלבד (Grow דרך Make). נאכף בשרת לפני כל פתיחת עסקה אצל ספק
 * אמיתי, כך שאי אפשר לעקוף אותו דרך ה-API (כרטיסיות 10/20, כרטיסיית סדנאות, תשלום בכסף על הזמנה). התשתיות לשאר
 * סוגי הרכישה נשארות בקוד לשירותים עתידיים; ההרחבה תיעשה בשינוי מפורש של הרשימה הזו בלבד.
 * ספק הבדיקות (mock, סביבת בדיקות אוטומטיות בלבד) אינו מוגבל כדי שבדיקות התשתית הקיימות ימשיכו לרוץ.
 */
export const ONLINE_PACKAGE_SCOPE: readonly { hours: number; workshop: boolean }[] = [{ hours: 5, workshop: false }];

const isScopedProvider = (provider: Pick<PaymentProvider, "name">) => provider.name !== "mock";

export function isOnlinePackageAllowed(provider: Pick<PaymentProvider, "name">, hours: number, workshop: boolean): boolean {
  if (!isScopedProvider(provider)) return true;
  return ONLINE_PACKAGE_SCOPE.some((s) => s.hours === hours && s.workshop === workshop);
}

export function assertOnlinePackageAllowed(provider: Pick<PaymentProvider, "name">, hours: number, workshop: boolean) {
  if (!isOnlinePackageAllowed(provider, hours, workshop)) {
    throw new PaymentFlowError("בשלב זה ניתן לרכוש באתר רק כרטיסייה רגילה של 5 שעות", "INVALID");
  }
}

/** תשלום בכסף על הזמנה בודדת אינו חלק מהיקף ההשקה: הזמנה משולמת מיתרת הכרטיסייה (או חוב באישור מנהל) */
export function assertOnlineBookingPaymentAllowed(provider: Pick<PaymentProvider, "name">) {
  if (isScopedProvider(provider)) {
    throw new PaymentFlowError("בשלב זה תשלום מקוון זמין רק לרכישת כרטיסייה של 5 שעות. ניתן להזמין מיתרת הכרטיסייה", "INVALID");
  }
}
