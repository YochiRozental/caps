import type { Prisma } from "@/generated/prisma/client";

/**
 * הרשמה שטרם הושלמה אינה "משתמש ממתין לאישור מנהל". אינה מוצגת ברשימת המשתמשים, אינה נספרת, אין עליה התראה למנהל
 * ואין לאשר אותה (גם לא דרך ה-API).
 *
 * מי נחשב "הרשמה שטרם הושלמה":
 *  - הרשמה בסיסמה שממתינה לאימות (signupPending).
 *  - משתמש Google (ללא סיסמה, עם חשבון Google) שטרם שמר את כל פרטי החובה: שם פרטי, שם משפחה, פלאפון, ת"ז והצהרת 18+
 *    (נשמרים יחד, בטרנזקציה אחת עם אישור התקנון, במסך complete-profile). חל גם על משתמשים קיימים שעדיין ממתינים.
 *  - משתמש Google חדש בלי emailVerifiedAt, שנוצר מאז הפעלת מנגנון האימות. Google מהימן (Gmail/Workspace) מאומת מיד.
 * משתמשים מאושרים או חסומים, חשבון עם סיסמה שקושר ל-Google ומשתמש שנוצר ע"י מנהל אינם נכללים.
 */
export const EMAIL_VERIFICATION_ROLLOUT = new Date("2026-12-08T00:00:00Z");

const pendingGoogleOnlyWhere = {
  role: "CLIENT",
  status: "PENDING",
  passwordHash: null,
  oauthAccounts: { some: {} },
} satisfies Prisma.UserWhereInput;

/** משתמש Google ממתין שטרם שמר את כל פרטי החובה */
export const incompleteGoogleSignupWhere: Prisma.UserWhereInput = {
  ...pendingGoogleOnlyWhere,
  OR: [{ firstName: null }, { lastName: null }, { phone: null }, { idNumber: null }, { adultDeclaredAt: null }],
};

export const unverifiedNewUserWhere: Prisma.UserWhereInput = {
  OR: [
    { signupPending: true },
    incompleteGoogleSignupWhere,
    { ...pendingGoogleOnlyWhere, email: { not: null }, emailVerifiedAt: null, createdAt: { gte: EMAIL_VERIFICATION_ROLLOUT } },
  ],
};

type GoogleSignupSubject = {
  role: string;
  status: string;
  passwordHash: string | null;
  hasGoogleAccount: boolean;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  idNumber: string | null;
  adultDeclaredAt: Date | null;
};

const isPendingGoogleOnly = (u: GoogleSignupSubject) => u.role === "CLIENT" && u.status === "PENDING" && !u.passwordHash && u.hasGoogleAccount;

export function isIncompleteGoogleSignup(u: GoogleSignupSubject): boolean {
  return isPendingGoogleOnly(u) && (!u.firstName || !u.lastName || !u.phone || !u.idNumber || !u.adultDeclaredAt);
}

export function isUnverifiedNewUser(
  u: GoogleSignupSubject & { email: string | null; emailVerifiedAt: Date | null; signupPending: boolean; createdAt: Date },
): boolean {
  if (u.signupPending || isIncompleteGoogleSignup(u)) return true;
  return isPendingGoogleOnly(u) && !!u.email && !u.emailVerifiedAt && u.createdAt.getTime() >= EMAIL_VERIFICATION_ROLLOUT.getTime();
}
