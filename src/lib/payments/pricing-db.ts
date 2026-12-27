import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError } from "@/lib/finance/errors";
import { isWorkshopRoom, roomPriceMultiplier } from "@/lib/payments/pricing";
import { validateRoomPrices, type RoomPriceInput } from "@/lib/payments/room-prices";
import { ROOM_KEYS } from "@/lib/rooms";
import type { RoomKey } from "@/generated/prisma/client";

/** גישה למסד של מחיר השעה הבודדת. שורה בודדת, ניתנת לעריכה ע"י מנהל בלבד (שרת בלבד). מחירי הכרטיסיות: catalog-db.ts */

const SINGLETON_ID = "default";

export interface RegularPricingDef {
  hourlyAgorot: number;
  /** חדר סדנאות: שעה בודדת (ברירת מחדל כפול מהרגיל, נערך ע"י מנהל) */
  workshopHourlyAgorot: number;
  updatedAt: Date;
  updatedById: string | null;
  /** מחירים פרטניים פעילים לפי חדר (מחיר לשעה לחדר עצמו, גם ב-1+2) */
  roomHourlyAgorot?: Partial<Record<string, number>>;
}

/** התמחור הנוכחי. נקרא מהמסד בכל קריאה (אין Cache בתהליך), כך שעדכון מנהל חל באופן מיידי */
export async function getRegularPricing(db: Pick<PrismaClient, "regularPricing" | "roomPrice"> = defaultDb): Promise<RegularPricingDef> {
  const [row, rooms] = await Promise.all([db.regularPricing.findUnique({ where: { id: SINGLETON_ID } }), db.roomPrice.findMany({ where: { active: true } })]);
  if (!row) throw new FinanceError("התמחור לא אותחל במסד", "NOT_FOUND");
  return { ...row, roomHourlyAgorot: Object.fromEntries(rooms.map((r) => [r.roomKey, r.hourlyAgorot])) };
}

/** כל שורות המחיר הפרטני, כולל מושבתות (לניהול) */
export function listRoomPrices(db: Pick<PrismaClient, "roomPrice"> = defaultDb) {
  return db.roomPrice.findMany({ select: { id: true, roomKey: true, hourlyAgorot: true, active: true }, orderBy: { createdAt: "asc" } });
}

/**
 * מחיר שעה בודדת לחדר: מחיר פרטני פעיל לחדר, ואם אין - ברירת המחדל לפי סוג החדר: חדר סדנאות במחיר נפרד; קפסולה 1+2 (שני חדרים) במחיר כפול ממחיר חדר רגיל.
 * מקור יחיד לכל מסלולי התמחור (הצעת מחיר, החזקה ותשלום, חוב מנהל, תצוגה), כך שאין כפילות לוגיקה.
 */
export function hourlyAgorotFor(p: Pick<RegularPricingDef, "hourlyAgorot" | "workshopHourlyAgorot" | "roomHourlyAgorot">, roomKey: string): number {
  const own = p.roomHourlyAgorot?.[roomKey];
  if (own !== undefined) return own;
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
export async function saveRegularPricing(params: { adminId: string; input: RegularPricingInput; rooms?: RoomPriceInput[]; db?: PrismaClient }): Promise<RegularPricingDef> {
  const { adminId, input, rooms, db = defaultDb } = params;
  const problem = rooms && validateRoomPrices(rooms, ROOM_KEYS);
  if (problem) throw new FinanceError(problem, "INVALID");
  await db.$transaction(async (tx) => {
    if (rooms) await saveRoomPrices(tx, adminId, rooms);
    const before = await tx.regularPricing.findUnique({ where: { id: SINGLETON_ID } });
    if (!before) throw new FinanceError("התמחור לא אותחל במסד", "NOT_FOUND");
    const changed = (Object.keys(input) as (keyof RegularPricingInput)[]).some((k) => before[k] !== input[k]);
    if (!changed) return;
    await await tx.regularPricing.update({ where: { id: SINGLETON_ID }, data: { ...input, updatedById: adminId } });
    await writeAudit(tx, {
      action: "pricing.update",
      adminId,
      entityType: "RegularPricing",
      entityId: SINGLETON_ID,
      outcome: "ok",
      before: pickPricing(before),
      after: pickPricing(input),
    });
  });
  return getRegularPricing(db);
}

/** שמירת המחירים הפרטניים: עדכון, הוספה, והשבתת שורות שלא נשלחו. כל שינוי נרשם ביומן הביקורת */
async function saveRoomPrices(tx: Prisma.TransactionClient, adminId: string, rooms: RoomPriceInput[]) {
  // שמירות מקבילות בטור
  await tx.$executeRaw`LOCK TABLE "RoomPrice" IN EXCLUSIVE MODE`;
  const existing = await tx.roomPrice.findMany();
  const byId = new Map(existing.map((r) => [r.id, r]));
  for (const r of rooms) {
    // חדר של שורה שמורה אינו משתנה
    if (r.id && byId.get(r.id)?.roomKey !== r.roomKey) throw new FinanceError("שורת מחיר לא קיימת", "NOT_FOUND");
    if (!r.id && existing.some((e) => e.roomKey === r.roomKey)) throw new FinanceError("לחדר זה כבר קיים מחיר פרטני", "CONFLICT");
  }
  const sent = new Map(rooms.filter((r) => r.id).map((r) => [r.id!, r]));
  const audit = (action: string, id: string, before: Record<string, unknown> | null, after: Record<string, unknown>) =>
    writeAudit(tx, { action, adminId, entityType: "RoomPrice", entityId: id, outcome: "ok", before, after });
  for (const before of existing) {
    const next = sent.get(before.id) ?? { hourlyAgorot: before.hourlyAgorot, active: false };
    if (next.hourlyAgorot === before.hourlyAgorot && next.active === before.active) continue;
    const data = { hourlyAgorot: next.hourlyAgorot, active: next.active };
    await tx.roomPrice.update({ where: { id: before.id }, data });
    await audit("room_price.update", before.id, { roomKey: before.roomKey, hourlyAgorot: before.hourlyAgorot, active: before.active }, { roomKey: before.roomKey, ...data });
  }
  for (const r of rooms.filter((x) => !x.id)) {
    const data = { roomKey: r.roomKey as RoomKey, hourlyAgorot: r.hourlyAgorot, active: r.active };
    const created = await tx.roomPrice.create({ data });
    await audit("room_price.create", created.id, null, data);
  }
}
