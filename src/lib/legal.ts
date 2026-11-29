import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";

/**
 * תשתית לתיעוד אישורי מסמכים משפטיים (תקנון וכד'). אין כאן נוסח ואין אכיפה: כל עוד אין גרסה מפורסמת
 * (publishedAt), currentPublishedVersion מחזיר null, אף זרימה אינה דורשת אישור, ואף משתמש קיים אינו נחסם.
 * ההטמעה (עמודים, קישורים בפוטר, תיבות אישור) תיעשה במשימה נפרדת לאחר קבלת הנוסחים המאושרים.
 */

export type LegalDocumentKind = "TERMS";
export type LegalAcceptanceContext = "REGISTRATION" | "PURCHASE";
export type LegalAcceptanceMethod = "CREDENTIALS" | "GOOGLE";

type Db = Pick<PrismaClient, "legalDocumentVersion" | "legalAcceptance">;

/** הגרסה המפורסמת האחרונה (לפי מועד פרסום), או null אם טרם פורסמה גרסה */
export async function currentPublishedVersion(kind: LegalDocumentKind, db: Db = defaultDb, now: Date = new Date()) {
  return db.legalDocumentVersion.findFirst({ where: { kind, publishedAt: { lte: now } }, orderBy: { publishedAt: "desc" } });
}

/** האם נדרש אישור כרגע: רק כשיש גרסה מפורסמת שהמשתמש טרם אישר בהקשר הזה. בלי גרסה מפורסמת — לעולם לא */
export async function needsAcceptance(params: { userId: string; kind: LegalDocumentKind; context: LegalAcceptanceContext }, db: Db = defaultDb): Promise<boolean> {
  const version = await currentPublishedVersion(params.kind, db);
  if (!version) return false;
  const existing = await db.legalAcceptance.findFirst({ where: { userId: params.userId, documentVersionId: version.id, context: params.context } });
  return !existing;
}

/**
 * תיעוד אישור לגרסה מפורסמת. אידמפוטנטי: אישור הרשמה נשמר פעם אחת לגרסה, ואישור רכישה פעם אחת לכל תשלום.
 * גרסה שלא פורסמה אינה ניתנת לאישור (אין אישור למסמך שטרם פורסם).
 */
export async function recordLegalAcceptance(
  params: { userId: string; documentVersionId: string; context: LegalAcceptanceContext; method?: LegalAcceptanceMethod; paymentId?: string; appointmentId?: string },
  db: Db = defaultDb,
  now: Date = new Date()
) {
  const version = await db.legalDocumentVersion.findUnique({ where: { id: params.documentVersionId } });
  if (!version?.publishedAt || version.publishedAt.getTime() > now.getTime()) throw new Error("legal_version_not_published");
  if (params.context === "PURCHASE" && !params.paymentId && !params.appointmentId) throw new Error("purchase_acceptance_requires_reference");
  const existing = await db.legalAcceptance.findFirst({
    where: { userId: params.userId, documentVersionId: version.id, context: params.context, paymentId: params.paymentId ?? null },
  });
  if (existing) return existing;
  return db.legalAcceptance.create({
    data: {
      userId: params.userId,
      documentVersionId: version.id,
      context: params.context,
      method: params.method ?? null,
      paymentId: params.paymentId ?? null,
      appointmentId: params.appointmentId ?? null,
      acceptedAt: now,
    },
  });
}
