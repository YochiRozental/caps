import { msg } from "@/lib/booking-messages";
import { PaymentFlowError } from "@/lib/payments/shared";

/**
 * הסכום שהלקוח ראה ואישר. חובה בכל נתיב לקוח שפותח חיוב: בקשה בלעדיו (או עם ערך שאינו מספר שלם) נדחית, כך שאי אפשר
 * לדלג על ההשוואה. הערך אינו קובע את המחיר - המחיר מחושב בשרת בלבד, והוא רק תקרה לחיוב.
 */
export function requireShownAmount(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
  return value;
}

/** לא פותחים חיוב בסכום גבוה מזה שהלקוח ראה. undefined = מסלול שאינו אישור לקוח באתר (מנהל, טלפון) */
export function assertNotAboveShown(amountAgorot: number, shownAgorot: number | undefined) {
  if (shownAgorot !== undefined && amountAgorot > shownAgorot) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
}
