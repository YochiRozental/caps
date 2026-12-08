import type { Prisma } from "@/generated/prisma/client";

/**
 * הרשמה חדשה שכתובת המייל שלה טרם אומתה אינה "משתמש ממתין לאישור מנהל": היא עדיין לא עברה את שלב הוכחת הבעלות.
 * אינה מוצגת ברשימת המשתמשים, אינה נספרת, ואין לאשר אותה (גם לא דרך ה-API). רק אחרי אימות מוצלח היא הופכת לממתינה לאישור.
 *
 * מי נחשב "הרשמה חדשה שלא אומתה":
 *  - הרשמה בסיסמה שממתינה לאימות (signupPending).
 *  - משתמש Google חדש (ללא סיסמה, עם חשבון Google) בלי emailVerifiedAt, שנוצר מאז הפעלת המנגנון. Google מהימן (Gmail/Workspace) מאומת מיד.
 * משתמשים ותיקים (נוצרו לפני ההפעלה) לעולם אינם נכללים: סטטוס האישור והנראות שלהם נשמרים. משתמש שנוצר ע"י מנהל אינו נכלל.
 */
export const EMAIL_VERIFICATION_ROLLOUT = new Date("2026-12-08T00:00:00Z");

export const unverifiedNewUserWhere: Prisma.UserWhereInput = {
  OR: [
    { signupPending: true },
    {
      role: "CLIENT",
      status: "PENDING",
      email: { not: null },
      emailVerifiedAt: null,
      passwordHash: null,
      oauthAccounts: { some: {} },
      createdAt: { gte: EMAIL_VERIFICATION_ROLLOUT },
    },
  ],
};

export function isUnverifiedNewUser(u: {
  role: string;
  status: string;
  email: string | null;
  emailVerifiedAt: Date | null;
  signupPending: boolean;
  passwordHash: string | null;
  hasGoogleAccount: boolean;
  createdAt: Date;
}): boolean {
  if (u.signupPending) return true;
  return (
    u.role === "CLIENT" &&
    u.status === "PENDING" &&
    !!u.email &&
    !u.emailVerifiedAt &&
    !u.passwordHash &&
    u.hasGoogleAccount &&
    u.createdAt.getTime() >= EMAIL_VERIFICATION_ROLLOUT.getTime()
  );
}
