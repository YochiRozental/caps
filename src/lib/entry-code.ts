import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/finance/audit";
import { entryCodeProblem } from "@/lib/entry-code-format";

/**
 * קוד הכניסה לקפסולה: מקור האמת היחיד לאתר ולקו הטלפון. נקרא מהמסד בכל פעם (בלי מטמון), כך שעדכון חל מיד.
 * הקוד לעולם אינו נרשם בלוג או ביומן הביקורת.
 */
const KEY = "capsuleEntryCode";

export class EntryCodeError extends Error {}

/** מחרוזת ריקה = ביטול הקוד. נשמרת כמחרוזת: אפסים מובילים, רישיות האותיות, # ו-* נשמרים כפי שהם */
export function parseEntryCode(value: unknown): string {
  if (typeof value !== "string") throw new EntryCodeError("יש להזין את הקוד כטקסט");
  const code = value.trim();
  const problem = entryCodeProblem(code);
  if (problem) throw new EntryCodeError(problem);
  return code;
}

export async function getEntryCode(): Promise<string | null> {
  const row = await prisma.systemSetting.findUnique({ where: { key: KEY } });
  return row?.value || null;
}

/** לשימוש אחרי הזמנה שהושלמה: תקלה בקריאת הקוד לעולם אינה מפילה את ההזמנה */
export async function getEntryCodeSafe(): Promise<string | null> {
  try {
    return await getEntryCode();
  } catch (err) {
    console.error("[entry-code] read failed", err instanceof Error ? err.name : "unknown");
    return null;
  }
}

export async function setEntryCode(adminId: string, value: unknown): Promise<string | null> {
  const code = parseEntryCode(value);
  await prisma.$transaction(async (tx) => {
    if (code === "") await tx.systemSetting.deleteMany({ where: { key: KEY } });
    else await tx.systemSetting.upsert({ where: { key: KEY }, create: { key: KEY, value: code, updatedById: adminId }, update: { value: code, updatedById: adminId } });
    await writeAudit(tx, { action: code ? "entry_code.updated" : "entry_code.cleared", adminId, entityType: "SystemSetting", entityId: KEY, outcome: "ok" });
  });
  return code || null;
}
