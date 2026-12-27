import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError } from "@/lib/finance/errors";
import { jerusalemParts } from "@/lib/opening-hours";
import { validatePromotion, type Promotion, type PromotionInput } from "@/lib/payments/promotions";

/** גישה למבצעים (שרת בלבד). נקרא מהמסד בכל קריאה, כך ששינוי מנהל חל מיידית */

const select = {
  id: true, title: true, badge: true, description: true, discountLabel: true, discountType: true, discountValue: true,
  appliesToBooking: true, cardIds: true, usageLimit: true, startDate: true, endDate: true, active: true, published: true,
} as const;

/** activeOnly = פעילים וגם בתוך תאריכי התוקף ברגע now: כל תצוגה וכל חיוב עוברים דרך כאן */
export async function listPromotions(options: { activeOnly?: boolean; publishedOnly?: boolean; now?: Date; db?: Pick<Prisma.TransactionClient, "promotion"> } = {}): Promise<Promotion[]> {
  const { activeOnly = false, publishedOnly = false, now = new Date(), db = defaultDb } = options;
  const today = jerusalemParts(now).date;
  const inDates = [{ OR: [{ startDate: null }, { startDate: { lte: today } }] }, { OR: [{ endDate: null }, { endDate: { gte: today } }] }];
  const rows = await db.promotion.findMany({
    where: { ...(activeOnly ? { active: true, AND: inDates } : {}), ...(publishedOnly ? { published: true } : {}) },
    select,
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  return rows as Promotion[];
}

/** יצירה או עדכון של מבצע אחד. אין מחיקה (רק כיבוי). נרשם ביומן הביקורת. אינו נוגע בתשלומים קיימים */
export async function savePromotion(params: { adminId: string; input: PromotionInput; db?: PrismaClient }): Promise<Promotion[]> {
  const { adminId, db = defaultDb } = params;
  const { id, ...raw } = params.input;
  const data = {
    ...raw,
    title: raw.title.trim(),
    badge: raw.badge.trim(),
    description: raw.description.trim(),
    discountLabel: raw.discountLabel.trim(),
    cardIds: [...new Set(raw.cardIds)],
  };
  const problem = validatePromotion(data);
  if (problem) throw new FinanceError(problem, "INVALID");

  await db.$transaction(async (tx) => {
    const cards = await tx.packageCatalogItem.count({ where: { id: { in: data.cardIds }, workshop: false } });
    if (cards !== data.cardIds.length) throw new FinanceError("כרטיסייה לא קיימת", "NOT_FOUND");
    const before = id ? await tx.promotion.findUnique({ where: { id }, select }) : null;
    if (id && !before) throw new FinanceError("המבצע לא קיים", "NOT_FOUND");
    const saved = id ? await tx.promotion.update({ where: { id }, data, select }) : await tx.promotion.create({ data, select });
    await writeAudit(tx, {
      action: id ? "promotion.update" : "promotion.create",
      adminId,
      entityType: "Promotion",
      entityId: saved.id,
      outcome: "ok",
      ...(before ? { before } : {}),
      after: data,
    });
  });
  return listPromotions({ db });
}
