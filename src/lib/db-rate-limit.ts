import type { PrismaClient } from "@/generated/prisma/client";

/**
 * הגבלת קצב בחלון קבוע, עמידה במסד (טבלת PinThrottle הקיימת), ולכן תקפה בכל מופע של השרת ושורדת הפעלה מחדש.
 * (המגביל שבזיכרון ב-form-guard נשאר שכבה נוספת בלבד: ב-Render כל מופע וכל deploy מאפסים אותו.)
 * הספירה נעשית תחת נעילת שורה (FOR UPDATE), כך שבקשות מקבילות אינן עוקפות את התקרה. בקשה שנדחתה אינה נספרת.
 * בניגוד ל-reserveAttempt (שמונה בלי דעיכה עד חסימה), כאן המונה מתאפס מעצמו בתום החלון.
 * true = מותר, והבקשה נרשמה. false = התקרה בחלון הנוכחי כבר מוצתה.
 */
export async function consumeWindowedQuota(
  db: PrismaClient,
  params: { scope: string; subject: string; max: number; windowMs: number; now?: Date },
): Promise<boolean> {
  const { scope, subject, max, windowMs, now = new Date() } = params;
  return db.$transaction(async (tx) => {
    await tx.pinThrottle.createMany({ data: [{ scope, subject }], skipDuplicates: true });
    await tx.$queryRaw`SELECT 1 FROM "PinThrottle" WHERE "scope" = ${scope} AND "subject" = ${subject} FOR UPDATE`;
    const row = await tx.pinThrottle.findUniqueOrThrow({ where: { scope_subject: { scope, subject } } });
    const fresh = !row.windowStart || now.getTime() - row.windowStart.getTime() >= windowMs;
    if (!fresh && row.failedCount >= max) return false;
    await tx.pinThrottle.update({
      where: { scope_subject: { scope, subject } },
      data: { failedCount: fresh ? 1 : row.failedCount + 1, windowStart: fresh ? now : row.windowStart, lastAttemptAt: now },
    });
    return true;
  });
}

/** קריאה בלבד: האם התקרה בחלון הנוכחי כבר מוצתה (בלי לצרוך). לשימוש כשסופרים רק כשלונות */
export async function isWindowedQuotaExhausted(
  db: PrismaClient,
  params: { scope: string; subject: string; max: number; windowMs: number; now?: Date },
): Promise<boolean> {
  const { scope, subject, max, windowMs, now = new Date() } = params;
  const row = await db.pinThrottle.findUnique({ where: { scope_subject: { scope, subject } } });
  if (!row?.windowStart) return false;
  return now.getTime() - row.windowStart.getTime() < windowMs && row.failedCount >= max;
}

/** החזרת צריכה אחת, כשהפעולה שנספרה נכשלה בגלל תקלה */
export async function releaseWindowedQuota(db: PrismaClient, params: { scope: string; subject: string }) {
  const { scope, subject } = params;
  await db.pinThrottle.updateMany({ where: { scope, subject, failedCount: { gt: 0 } }, data: { failedCount: { decrement: 1 } } });
}

/** איפוס מונה (למשל אחרי התחברות מוצלחת) */
export async function resetWindowedQuota(db: PrismaClient, scope: string, subject: string) {
  await db.pinThrottle.deleteMany({ where: { scope, subject } });
}
