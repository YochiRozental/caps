/**
 * מבצעים: טיפוסים, אימות וחישוב ההנחה. פונקציות טהורות, משותפות לממשק הניהול ולשרת. הנתונים במסד (promotions-db.ts).
 * מבצעים אינם מצטברים: לכל רכישה חל מבצע אחד, זה שנותן את ההנחה הגדולה ביותר.
 */

export type DiscountType = "PERCENT" | "AMOUNT";

/** INTRO = הטבת היכרות (אחת ללקוח, משותפת לכל מבצעי ההיכרות), ONCE = פעם אחת ללקוח במבצע הזה, UNLIMITED = ללא הגבלה */
export const USAGE_LIMITS = ["INTRO", "ONCE", "UNLIMITED"] as const;
export type UsageLimit = (typeof USAGE_LIMITS)[number];

export interface PromotionInput {
  /** ריק = מבצע חדש */
  id?: string;
  title: string;
  badge: string;
  description: string;
  /** שם ההנחה בפירוט המחיר שהלקוח רואה בעת הרכישה (גם כשהמבצע אינו מוצג באתר) */
  discountLabel: string;
  discountType: DiscountType;
  /** אחוזים (1-99) או אגורות */
  discountValue: number;
  appliesToBooking: boolean;
  /** כרטיסיות רגילות מהקטלוג שהמבצע חל על רכישתן */
  cardIds: string[];
  usageLimit: UsageLimit;
  /** YYYY-MM-DD בשעון ירושלים, כולל היום עצמו. null = ללא הגבלה */
  startDate: string | null;
  endDate: string | null;
  active: boolean;
  published: boolean;
}

export type Promotion = PromotionInput & { id: string };

export const MAX_PROMOTION_TITLE = 80;
export const MAX_PROMOTION_DESCRIPTION = 500;
export const MAX_DISCOUNT_LABEL = 60;
/** תשלום לעולם אינו מתאפס: נשאר לפחות שקל אחד */
export const MIN_CHARGE_AGOROT = 100;

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s);

/** null = תקין */
export function validatePromotion(p: PromotionInput): string | null {
  if (!p.title.trim()) return "יש להזין כותרת";
  if (p.title.trim().length > MAX_PROMOTION_TITLE || p.badge.trim().length > MAX_PROMOTION_TITLE) return "הכותרת או התגית ארוכות מדי";
  if (p.description.trim().length > MAX_PROMOTION_DESCRIPTION) return "התיאור ארוך מדי";
  if (!p.discountLabel.trim()) return "יש להזין את שם ההנחה בפירוט המחיר";
  if (p.discountLabel.trim().length > MAX_DISCOUNT_LABEL) return "שם ההנחה ארוך מדי";
  if (p.discountType !== "PERCENT" && p.discountType !== "AMOUNT") return "סוג הנחה לא תקין";
  if (p.discountType === "PERCENT" && !(Number.isInteger(p.discountValue) && p.discountValue >= 1 && p.discountValue <= 99)) return "אחוז ההנחה חייב להיות מספר שלם בין 1 ל-99";
  if (p.discountType === "AMOUNT" && !(Number.isInteger(p.discountValue) && p.discountValue >= 100 && p.discountValue <= 10_000_000)) return "סכום ההנחה חייב להיות בין ₪1 ל-₪100,000";
  if (!p.appliesToBooking && p.cardIds.length === 0) return "יש לבחור על מה המבצע חל";
  if (!USAGE_LIMITS.includes(p.usageLimit)) return "הגבלת מימוש לא תקינה";
  if ([p.startDate, p.endDate].some((d) => d !== null && !isDate(d))) return "תאריך לא תקין";
  if (p.startDate && p.endDate && p.startDate > p.endDate) return "תאריך הסיום קודם לתאריך ההתחלה";
  return null;
}

export function discountFor(p: Pick<PromotionInput, "discountType" | "discountValue">, baseAgorot: number): number {
  const raw = p.discountType === "PERCENT" ? Math.round((baseAgorot * p.discountValue) / 100) : p.discountValue;
  return Math.max(0, Math.min(raw, baseAgorot - MIN_CHARGE_AGOROT));
}

export interface AppliedDiscount {
  discountAgorot: number;
  promotionId: string | null;
  discountLabel: string | null;
  /** ההנחה מנצלת את הטבת ההיכרות של הלקוח */
  discountOnce: boolean;
  /** ההנחה מנצלת את המימוש החד-פעמי של המבצע הזה */
  discountPromoOnce: boolean;
}

export const NO_DISCOUNT: AppliedDiscount = { discountAgorot: 0, promotionId: null, discountLabel: null, discountOnce: false, discountPromoOnce: false };

export type PromotionTarget = { booking: true } | { cardId: string };

/**
 * ההנחה הטובה ביותר לרכישה. available = ללקוח עוד נשאר מימוש למבצע מוגבל (INTRO או ONCE). תאריכי התוקף מסוננים
 * בשליפה (listPromotions). בשוויון עדיף מה שעולה ללקוח פחות: ללא הגבלה, אחר כך חד-פעמי למבצע, ולבסוף היכרות.
 */
export function bestDiscount(promotions: Promotion[], target: PromotionTarget, baseAgorot: number, available: (p: Promotion) => boolean): AppliedDiscount {
  const cost: Record<UsageLimit, number> = { UNLIMITED: 0, ONCE: 1, INTRO: 2 };
  let best = NO_DISCOUNT;
  let bestCost = 0;
  for (const p of promotions) {
    if (!p.active || (p.usageLimit !== "UNLIMITED" && !available(p))) continue;
    if ("booking" in target ? !p.appliesToBooking : !p.cardIds.includes(target.cardId)) continue;
    const discountAgorot = discountFor(p, baseAgorot);
    if (discountAgorot <= 0 || discountAgorot < best.discountAgorot || (discountAgorot === best.discountAgorot && cost[p.usageLimit] >= bestCost)) continue;
    best = { discountAgorot, promotionId: p.id, discountLabel: p.discountLabel, discountOnce: p.usageLimit === "INTRO", discountPromoOnce: p.usageLimit === "ONCE" };
    bestCost = cost[p.usageLimit];
  }
  return best;
}
