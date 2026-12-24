import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError } from "@/lib/finance/errors";
import { isWorkshopRoom, roomPriceMultiplier } from "@/lib/payments/pricing";

/** גישה למסד של מחיר השעה הבודדת. שורה בודדת, ניתנת לעריכה ע"י מנהל בלבד (שרת בלבד). מחירי הכרטיסיות: catalog-db.ts */

const SINGLETON_ID = "default";

export interface RegularPricingDef {
  hourlyAgorot: number;
  /** חדר סדנאות: שעה בודדת (ברירת מחדל כפול מהרגיל, נערך ע"י מנהל) */
  workshopHourlyAgorot: number;
  updatedAt: Date;
  updatedById: string | null;
}

type Row = RegularPricingDef & { id: string };

/** התמחור הנוכחי. נקרא מהמסד בכל קריאה (אין Cache בתהליך), כך שעדכון מנהל חל באופן מיידי */
export async function getRegularPricing(db: Pick<PrismaClient, "regularPricing"> = defaultDb): Promise<RegularPricingDef> {
  const row = await db.regularPricing.findUnique({ where: { id: SINGLETON_ID } });
  if (!row) throw new FinanceError("התמחור לא אותחל במסד", "NOT_FOUND");
  return row;
}

/**
 * מחיר שעה בודדת לפי סוג החדר: חדר סדנאות במחיר נפרד; קפסולה 1+2 (שני חדרים) במחיר כפול ממחיר חדר רגיל.
 * מקור יחיד לכל מסלולי התמחור (הצעת מחיר, החזקה ותשלום, חוב מנהל, תצוגה), כך שאין כפילות לוגיקה.
 */
export function hourlyAgorotFor(p: Pick<RegularPricingDef, "hourlyAgorot" | "workshopHourlyAgorot">, roomKey: string): number {
  if (isWorkshopRoom(roomKey)) return p.workshopHourlyAgorot;
  return p.hourlyAgorot * roomPriceMultiplier(roomKey);
}

export interface RegularPricingInput {
  hourlyAgorot: number;
  workshopHourlyAgorot: number;
}

function positiveAgorot(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new FinanceError(`${label} חייב להיות מספר שלם חיובי של אגורות`, "INVALID");
  }
  return value;
}

/** אימות קלט לשמירה. מחזיר את הערכים המנורמלים או זורק FinanceError עם הודעה ברורה */
export function validateRegularPricingInput(input: Record<string, unknown>): RegularPricingInput {
  return {
    hourlyAgorot: positiveAgorot(input.hourlyAgorot, "מחיר שעה בודדת"),
    workshopHourlyAgorot: positiveAgorot(input.workshopHourlyAgorot, "מחיר שעה בודדת בחדר סדנאות"),
  };
}

const pickPricing = (r: RegularPricingInput): Record<string, number> => ({
  hourlyAgorot: r.hourlyAgorot,
  workshopHourlyAgorot: r.workshopHourlyAgorot,
});

/**
 * שמירת התמחור הרגיל. עדכון במקום (אין היסטוריית גרסאות לשורה הזו — לא נדרשת: תשלומים וחבילות קיימים שומרים
 * את המחיר שנקבע להם בזמן הרכישה ב-Payment.amountAgorot / HoursPackage.pricePaidAgorot, ואינם תלויים בשורה הזו
 * אחרי מכן). עדכון חל מיידית על רכישות/הזמנות חדשות. נרשם ביומן הביקורת בתוך אותה טרנזקציה.
 */
export async function saveRegularPricing(params: { adminId: string; input: RegularPricingInput; db?: PrismaClient }): Promise<RegularPricingDef> {
  const { adminId, input, db = defaultDb } = params;
  return db.$transaction(async (tx) => {
    const before = await tx.regularPricing.findUnique({ where: { id: SINGLETON_ID } });
    if (!before) throw new FinanceError("התמחור לא אותחל במסד", "NOT_FOUND");
    const changed = (Object.keys(input) as (keyof RegularPricingInput)[]).some((k) => before[k] !== input[k]);
    if (!changed) return before;
    const updated: Row = await tx.regularPricing.update({ where: { id: SINGLETON_ID }, data: { ...input, updatedById: adminId } });
    await writeAudit(tx, {
      action: "pricing.update",
      adminId,
      entityType: "RegularPricing",
      entityId: SINGLETON_ID,
      outcome: "ok",
      before: pickPricing(before),
      after: pickPricing(input),
    });
    return updated;
  });
}
