import type { PrismaClient } from "@/generated/prisma/client";

/**
 * מצב החשבון העדכני מהמסד, לצורך אימות Session (JWT) בכל קריאה בצד השרת (Node).
 * הגרסה (sessionVersion) מוטמעת ב-JWT בהתחברות (token.sv) ומושווית לגרסה במסד: איפוס/החלפת סיסמה, שינוי תפקיד וחסימה מעלים אותה,
 * ולכן כל ה-Sessions הקיימים של המשתמש מתבטלים. בנוסף, role/status/mustChangePassword מתרעננים מהמסד בכל קריאה, כך שגם בלי
 * העלאת גרסה (למשל אישור מנהל) ה-Session משקף את המצב האמיתי ולא את המצב בזמן ההתחברות.
 * טוקנים שהונפקו לפני הוספת העמודה אינם נושאים גרסה ונחשבים 0, כמו ברירת המחדל במסד, ולכן אינם מתנתקים בפריסה.
 * משתמש שנמחק = מבוטל. תקלת מסד רגעית = "unknown" (לא מנתקים את כולם; כל פעולה אמיתית ממילא תיכשל בלי מסד, והנתיבים הרגישים קוראים מהמסד בעצמם).
 */
export type SessionClaims = {
  role: "CLIENT" | "ADMIN";
  status: "PENDING" | "APPROVED" | "BLOCKED";
  mustChangePassword: boolean;
  /** כתובת המייל מאומתת (או שאין כתובת לאמת) */
  emailVerified: boolean;
  name: string;
  email: string | null;
};

export type SessionCheck = { state: "revoked" } | { state: "unknown" } | { state: "ok"; claims: SessionClaims };

export async function checkSession(
  db: Pick<PrismaClient, "user">,
  userId: string,
  tokenVersion: number | undefined,
): Promise<SessionCheck> {
  try {
    const current = await db.user.findUnique({
      where: { id: userId },
      select: { name: true, sessionVersion: true, role: true, status: true, mustChangePassword: true, email: true, emailVerifiedAt: true },
    });
    if (!current || (tokenVersion ?? 0) !== current.sessionVersion) return { state: "revoked" };
    return { state: "ok", claims: { role: current.role, status: current.status, mustChangePassword: current.mustChangePassword, emailVerified: !!current.emailVerifiedAt || !current.email, name: current.name, email: current.email } };
  } catch (error) {
    console.error("[auth] session check failed:", error instanceof Error ? error.name : "unknown");
    return { state: "unknown" };
  }
}

/** האם ה-Session בוטל (תאימות לאחור לקוראים קיימים) */
export async function isSessionRevoked(db: Pick<PrismaClient, "user">, userId: string, tokenVersion: number | undefined): Promise<boolean> {
  return (await checkSession(db, userId, tokenVersion)).state === "revoked";
}
