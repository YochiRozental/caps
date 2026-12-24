import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError } from "@/lib/finance/errors";
import { validateCatalog, type CatalogCard, type CatalogInput } from "@/lib/payments/catalog";

/** גישה לקטלוג הכרטיסיות (שרת בלבד). נקרא מהמסד בכל קריאה, כך ששינוי מנהל חל מיידית */

const select = { id: true, name: true, hours: true, priceAgorot: true, workshop: true, active: true, trialEligible: true } as const;

export function listCatalog(options: { activeOnly?: boolean; workshop?: boolean; db?: PrismaClient } = {}): Promise<CatalogCard[]> {
  const { activeOnly = false, workshop, db = defaultDb } = options;
  return db.packageCatalogItem.findMany({
    where: { ...(activeOnly ? { active: true } : {}), ...(workshop === undefined ? {} : { workshop }) },
    select,
    orderBy: [{ workshop: "asc" }, { hours: "asc" }, { createdAt: "asc" }],
  });
}

/** הכרטיסייה הפעילה של מספר שעות וסוג; undefined = אינה נמכרת */
export async function findActiveCard(hours: unknown, workshop: boolean): Promise<CatalogCard | undefined> {
  if (typeof hours !== "number" || !Number.isInteger(hours)) return undefined;
  return (await defaultDb.packageCatalogItem.findFirst({ where: { hours, workshop, active: true }, select })) ?? undefined;
}

const snapshot = (c: CatalogInput) => ({ name: c.name, hours: c.hours, priceAgorot: c.priceAgorot, workshop: c.workshop, active: c.active });

/**
 * שמירת הטבלה כולה: עדכון קיימות, הוספת חדשות, והשבתת שורות שלא נשלחו (אין מחיקה). כל שינוי נרשם ביומן הביקורת.
 * אינה נוגעת בכרטיסיות שנרכשו או בתשלומים.
 */
export async function saveCatalog(params: { adminId: string; cards: CatalogInput[] }): Promise<CatalogCard[]> {
  const cards = params.cards.map((c) => ({ ...c, name: c.name.trim() }));
  const problem = validateCatalog(cards);
  if (problem) throw new FinanceError(problem, "INVALID");

  await defaultDb.$transaction(async (tx) => {
    // שמירות מקבילות בטור
    await tx.$executeRaw`LOCK TABLE "PackageCatalogItem" IN EXCLUSIVE MODE`;
    const existing = await tx.packageCatalogItem.findMany({ select });
    const byId = new Map(existing.map((c) => [c.id, c]));
    const sent = new Map<string, CatalogInput>();
    for (const c of cards) {
      if (!c.id) continue;
      if (!byId.has(c.id)) throw new FinanceError("כרטיסייה לא קיימת", "NOT_FOUND");
      if (sent.has(c.id)) throw new FinanceError("כרטיסייה מופיעה פעמיים", "INVALID");
      sent.set(c.id, c);
    }
    const changes = existing.flatMap((before) => {
      const next = snapshot(sent.get(before.id) ?? { ...before, active: false });
      return (Object.keys(next) as (keyof typeof next)[]).some((k) => next[k] !== before[k]) ? [{ before, next }] : [];
    });
    // קודם משביתים את מה שמשתנה, כדי שהחלפה בין שתי כרטיסיות לא תתנגש באינדקס
    await tx.packageCatalogItem.updateMany({ where: { id: { in: changes.map((c) => c.before.id) } }, data: { active: false } });
    for (const { before, next } of changes) {
      await tx.packageCatalogItem.update({ where: { id: before.id }, data: next });
      await writeAudit(tx, { action: "package_catalog.update", adminId: params.adminId, entityType: "PackageCatalogItem", entityId: before.id, outcome: "ok", before: snapshot(before), after: next });
    }
    for (const c of cards.filter((x) => !x.id)) {
      const created = await tx.packageCatalogItem.create({ data: snapshot(c) });
      await writeAudit(tx, { action: "package_catalog.create", adminId: params.adminId, entityType: "PackageCatalogItem", entityId: created.id, outcome: "ok", after: snapshot(c) });
    }
  });
  return listCatalog();
}
