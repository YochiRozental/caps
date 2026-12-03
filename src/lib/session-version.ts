import type { PrismaClient } from "@/generated/prisma/client";

/**
 * האם ה-Session (JWT) בוטל. הגרסה מוטמעת ב-JWT בהתחברות (token.sv) ומושווית לגרסה במסד; איפוס סיסמה מעלה אותה.
 * טוקנים שהונפקו לפני הוספת העמודה אינם נושאים גרסה ונחשבים 0, כמו ברירת המחדל במסד, ולכן אינם מתנתקים בפריסה.
 * משתמש שנמחק = מבוטל. תקלת מסד רגעית = לא מבוטל (לא מנתקים את כולם; כל פעולה אמיתית ממילא תיכשל בלי מסד).
 */
export async function isSessionRevoked(db: Pick<PrismaClient, "user">, userId: string, tokenVersion: number | undefined): Promise<boolean> {
  try {
    const current = await db.user.findUnique({ where: { id: userId }, select: { sessionVersion: true } });
    return !current || (tokenVersion ?? 0) !== current.sessionVersion;
  } catch (error) {
    console.error("[auth] session version check failed:", error instanceof Error ? error.name : "unknown");
    return false;
  }
}
