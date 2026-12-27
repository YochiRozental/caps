/**
 * מדיניות מספר התשלומים לרכישת כרטיסיות ומשמרות (פונקציה טהורה, מקור אמת יחיד בשרת). מבוססת על הסכום הסופי לתשלום באגורות,
 * אחרי הנחות (למשל הנחת התנסות). הזמנות חדר רגילות אינן משתמשות בה ונשארות בתשלום אחד.
 *
 *   עד 500 ₪ כולל (50,000 אגורות):            תשלום אחד
 *   מעל 500 ₪ ועד פחות מ-1,000 ₪:              עד 2 תשלומים
 *   1,000 ₪ ומעלה (100,000 אגורות ומעלה):      עד 3 תשלומים
 *
 * "עד N" משמעו שהלקוח רשאי לבחור בדף התשלום בתשלום אחד או בפריסה, ולא שהפריסה נכפית.
 */
export const INSTALLMENTS_ONE_UP_TO_AGOROT = 50_000;
export const INSTALLMENTS_THREE_FROM_AGOROT = 100_000;

export function maxPaymentsForAmount(finalAmountAgorot: number): 1 | 2 | 3 {
  if (!Number.isFinite(finalAmountAgorot) || finalAmountAgorot <= INSTALLMENTS_ONE_UP_TO_AGOROT) return 1;
  return finalAmountAgorot >= INSTALLMENTS_THREE_FROM_AGOROT ? 3 : 2;
}

/** נוסח ללקוח (בטוח לשימוש גם בדפדפן): מה אפשרי בפועל לסכום הזה */
export function installmentsText(maxPayments: number): string {
  return maxPayments <= 1 ? "תשלום אחד" : `תשלום אחד או פריסה לעד ${maxPayments} תשלומים`;
}
