/**
 * כרטיסייה מותאמת אישית (ממשק הניהול בלבד): מספר שעות ומחיר כולל שהמנהל קובע, בלי שינוי במחירון או ברכישה העצמאית.
 * מחיר 0 = הענקת שעות במתנה. פונקציות טהורות, כדי שהממשק והשרת ישתמשו באותם כללים. הכול באגורות שלמות.
 */

export const MAX_CUSTOM_HOURS = 500;
export const MAX_CUSTOM_PRICE_AGOROT = 10_000_000;
/** מחיר חיובי מינימלי (כמו בתמחור מנהל): לא מבצעים חיוב של פחות משקל */
export const MIN_CUSTOM_PRICE_AGOROT = 100;
/** סימון על Payment.adminPricingMode: הסכום והשעות נקבעו ע"י מנהל ולא מהמחירון */
export const CUSTOM_PRICING_MODE = "CUSTOM";

export interface CustomPackage {
  hours: number;
  priceAgorot: number;
}

export function customHoursError(hours: unknown): string | null {
  return typeof hours === "number" && Number.isInteger(hours) && hours >= 1 && hours <= MAX_CUSTOM_HOURS ? null : `מספר השעות חייב להיות מספר שלם בין 1 ל-${MAX_CUSTOM_HOURS}`;
}

export function customPriceError(priceAgorot: unknown): string | null {
  const ok = typeof priceAgorot === "number" && Number.isInteger(priceAgorot) && (priceAgorot === 0 || (priceAgorot >= MIN_CUSTOM_PRICE_AGOROT && priceAgorot <= MAX_CUSTOM_PRICE_AGOROT));
  return ok ? null : `המחיר הכולל חייב להיות 0 (מתנה) או בין ₪1 ל-₪${(MAX_CUSTOM_PRICE_AGOROT / 100).toLocaleString("en-US")}`;
}

/**
 * מחיר השעה שנשמר על הכרטיסייה לחישוב החזר על ניצול חלקי: מחיר השעה הרגילה, ואם שולם יותר ממנו לשעה - מה ששולם בפועל.
 * בלי זה, שעות שנוצלו בכרטיסייה יקרה מהמחירון היו מחושבות בזול וההחזר על היתרה היה גדול מדי. כרטיסייה מהמחירון אינה
 * מושפעת (המחיר לשעה בה אינו עולה על המחיר הרגיל).
 */
export function refundHourlyAgorot(regularHourlyAgorot: number, paidAgorot: number, hours: number): number {
  return Math.max(regularHourlyAgorot, Math.round(paidAgorot / hours));
}
