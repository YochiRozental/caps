import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { isUniqueViolation } from "@/lib/payments/shared";
import { LEGAL_DOCUMENTS, type LegalDocKey } from "@/content/legal";

/**
 * תיעוד אישורי מסמכים משפטיים. הנוסחים נמצאים ב-src/content/legal; כל נוסח מקבל גרסה לפי תאריך העדכון ו-hash של הטקסט,
 * כך שעריכת טקסט יוצרת גרסה חדשה בלי שינוי קוד. הגרסה הנוכחית נרשמת (ומתפרסמת) בעליית השרת או בשימוש הראשון.
 *
 * אכיפה: רק משתמש חדש - שנוצר אחרי הפרסום הראשון של התקנון - נדרש לאשר בהרשמה או בהשלמת הפרטים (כולל הרשמה דרך Google).
 * משתמשים קיימים אינם נדרשים לאשר, ומי שכבר אישר גרסה כלשהי אינו נדרש לאשר מחדש גרסה מעודכנת.
 */

export type LegalDocumentKind = "TERMS" | "PRIVACY";
export type LegalAcceptanceContext = "REGISTRATION" | "PURCHASE";
export type LegalAcceptanceMethod = "CREDENTIALS" | "GOOGLE" | "PHONE";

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

// ───────────── גרסאות הנוסחים הנוכחיים ואישור בהרשמה ─────────────

/** המסמכים שמאושרים בהרשמה ובהשלמת פרטים */
const REGISTRATION_DOCUMENTS: Record<LegalDocumentKind, LegalDocKey> = { TERMS: "terms", PRIVACY: "privacy" };

export const LEGAL_ACCEPTANCE_ERROR = "יש לאשר את התקנון ותנאי השימוש ואת קריאת מדיניות הפרטיות";

/** מזהה הגרסה של הנוסח הנוכחי: תאריך העדכון שבמסמך + קידומת ה-hash של הטקסט */
export function currentLegalVersionSpec(kind: LegalDocumentKind) {
  const entry = LEGAL_DOCUMENTS[REGISTRATION_DOCUMENTS[kind]];
  const contentHash = createHash("sha256").update(entry.source.trim(), "utf8").digest("hex");
  return { kind, version: `${entry.doc.updated ?? "undated"}-${contentHash.slice(0, 12)}`, contentHash, contentUrl: entry.path };
}

/** רושם ומפרסם את גרסת הנוסח הנוכחי אם טרם נרשמה (אידמפוטנטי, בטוח לריצה מקבילה) */
export async function ensureCurrentLegalVersion(kind: LegalDocumentKind, db: Db = defaultDb, now: Date = new Date()) {
  const spec = currentLegalVersionSpec(kind);
  const where = { kind_version: { kind: spec.kind, version: spec.version } };
  const existing = await db.legalDocumentVersion.findUnique({ where });
  if (existing?.publishedAt) return existing;
  if (existing) return db.legalDocumentVersion.update({ where: { id: existing.id }, data: { publishedAt: now } });
  try {
    return await db.legalDocumentVersion.create({ data: { ...spec, publishedAt: now } });
  } catch (err) {
    if (isUniqueViolation(err)) return db.legalDocumentVersion.findUniqueOrThrow({ where });
    throw err;
  }
}

export async function ensureCurrentLegalVersions(db: Db = defaultDb, now: Date = new Date()) {
  return { TERMS: await ensureCurrentLegalVersion("TERMS", db, now), PRIVACY: await ensureCurrentLegalVersion("PRIVACY", db, now) };
}

/**
 * האם המשתמש נדרש לאשר את התקנון ומדיניות הפרטיות: רק לקוח שנוצר אחרי הפרסום הראשון של התקנון ושטרם אישר אף גרסה
 * בהרשמה. משתמשים שנוצרו לפני כן - לעולם לא (אין דרישת אישור מחדש למשתמשים קיימים).
 */
export async function registrationAcceptanceRequired(user: { id: string; createdAt: Date; role: string }, db: Db = defaultDb): Promise<boolean> {
  if (user.role !== "CLIENT") return false;
  const first = await db.legalDocumentVersion.findFirst({ where: { kind: "TERMS", publishedAt: { not: null } }, orderBy: { publishedAt: "asc" } });
  if (!first?.publishedAt || user.createdAt.getTime() < first.publishedAt.getTime()) return false;
  const accepted = await db.legalAcceptance.findFirst({ where: { userId: user.id, context: "REGISTRATION", documentVersion: { kind: "TERMS" } } });
  return !accepted;
}

/** תיעוד אישור התקנון ומדיניות הפרטיות בגרסתם הנוכחית: מזהה משתמש, גרסה ומועד. ניתן להעביר טרנזקציה כ-db */
export async function recordRegistrationAcceptance(params: { userId: string; method: LegalAcceptanceMethod }, db: Db = defaultDb, now: Date = new Date()) {
  const versions = await ensureCurrentLegalVersions(db, now);
  for (const kind of ["TERMS", "PRIVACY"] as const) {
    await recordLegalAcceptance({ userId: params.userId, documentVersionId: versions[kind].id, context: "REGISTRATION", method: params.method }, db, now);
  }
}
