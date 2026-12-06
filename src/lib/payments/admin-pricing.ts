/**
 * תמחור מנהל להזמנת קליניקה ידנית (הזמנה בודדת בלבד, בלי שינוי במחירון או בהטבות הלקוח). פונקציות טהורות, ללא מסד
 * נתונים, כדי שהממשק (תצוגה מיידית) והשרת (ההכרעה הסופית) ישתמשו באותו חישוב. הכול באגורות שלמות.
 */

/** כפתורי ההנחה המהירים בממשק המנהל */
export const QUICK_DISCOUNT_PERCENTS = [5, 10, 15, 20, 25, 30, 50] as const;

/** מחיר סופי מינימלי לחיוב באשראי (אגורות): לא מבצעים חיוב באפס */
export const MIN_ADMIN_FINAL_AGOROT = 100;

export type AdminPricingInput =
  | { mode: "REGULAR" }
  | { mode: "MANUAL"; finalAgorot: number }
  | { mode: "PERCENT"; percent: number };

export interface AdminPriceResult {
  mode: "MANUAL" | "PERCENT";
  /** המחיר הרגיל המקורי */
  listAgorot: number;
  /** המחיר הסופי לחיוב */
  finalAgorot: number;
  discountAgorot: number;
  /** אחוז ההנחה בנקודות בסיס (1% = 100); null במחיר ידני */
  discountBp: number | null;
}

export class AdminPricingError extends Error {}

/** מנתח גוף בקשה לא מהימן לקלט תמחור. undefined/null = מחיר רגיל */
export function parseAdminPricing(raw: unknown): AdminPricingInput {
  if (raw === undefined || raw === null) return { mode: "REGULAR" };
  if (typeof raw !== "object") throw new AdminPricingError("תמחור לא תקין");
  const r = raw as Record<string, unknown>;
  if (r.mode === "REGULAR") return { mode: "REGULAR" };
  if (r.mode === "MANUAL") {
    if (typeof r.finalAgorot !== "number") throw new AdminPricingError("יש להזין מחיר סופי");
    return { mode: "MANUAL", finalAgorot: r.finalAgorot };
  }
  if (r.mode === "PERCENT") {
    if (typeof r.percent !== "number") throw new AdminPricingError("יש להזין אחוז הנחה");
    return { mode: "PERCENT", percent: r.percent };
  }
  throw new AdminPricingError("שיטת תמחור לא מוכרת");
}

/**
 * מחשב את המחיר הסופי להזמנה. null = מחיר רגיל (אין שינוי). שגיאה כשהקלט אינו תקין:
 * מחיר ידני: מספר שלם של אגורות, מינימום ₪1, ולא יותר מהמחיר הרגיל. אחוז: מעל 0 ועד 100 (לא כולל), עד שתי ספרות אחרי הנקודה,
 * וההנחה מעוגלת לאגורה. המחיר הסופי אחרי הנחה חייב להיות לפחות ₪1.
 */
export function computeAdminPrice(listAgorot: number, input: AdminPricingInput): AdminPriceResult | null {
  if (!Number.isInteger(listAgorot) || listAgorot <= 0) throw new AdminPricingError("המחיר הרגיל אינו תקין");
  if (input.mode === "REGULAR") return null;

  if (input.mode === "MANUAL") {
    const final = input.finalAgorot;
    if (!Number.isInteger(final)) throw new AdminPricingError("המחיר הסופי חייב להיות סכום תקין באגורות");
    if (final < MIN_ADMIN_FINAL_AGOROT) throw new AdminPricingError("המחיר הסופי חייב להיות לפחות ₪1");
    if (final > listAgorot) throw new AdminPricingError("המחיר הסופי לא יכול לעלות על המחיר הרגיל");
    return { mode: "MANUAL", listAgorot, finalAgorot: final, discountAgorot: listAgorot - final, discountBp: null };
  }

  const bp = Math.round(input.percent * 100);
  if (!Number.isFinite(input.percent) || Math.abs(bp - input.percent * 100) > 1e-6) {
    throw new AdminPricingError("אחוז ההנחה יכול לכלול עד שתי ספרות אחרי הנקודה");
  }
  if (bp <= 0 || bp >= 10_000) throw new AdminPricingError("אחוז ההנחה חייב להיות מעל 0 ופחות מ-100");
  const discount = Math.round((listAgorot * bp) / 10_000);
  const final = listAgorot - discount;
  if (final < MIN_ADMIN_FINAL_AGOROT) throw new AdminPricingError("המחיר הסופי חייב להיות לפחות ₪1");
  return { mode: "PERCENT", listAgorot, finalAgorot: final, discountAgorot: discount, discountBp: bp };
}
