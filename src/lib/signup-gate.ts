import type { PrismaClient } from "@/generated/prisma/client";
import { isUnverifiedNewUser } from "@/lib/unverified-signup";

/**
 * שער השלמת הרשמה: כל עוד ההרשמה לא הושלמה (ראו unverified-signup) אין כניסה לאתר המחובר. דפים מופנים למסך ההשלמה
 * ו-API נחסם. ההחלטה נקראת תמיד ממסד הנתונים ולא מה-Session, ולכן מיד אחרי השמירה השער נפתח ואין לולאת הפניה.
 */
export const COMPLETE_PROFILE_PATH = "/complete-profile";
export const VERIFY_EMAIL_PATH = "/verify-email";

/** דפים פתוחים גם לפני השלמה: מסכי ההשלמה עצמם, המסמכים המשפטיים (שצריך לקרוא לפני אישורם) וביטול עסקה */
const OPEN_PAGES = [COMPLETE_PROFILE_PATH, VERIFY_EMAIL_PATH, "/terms", "/privacy", "/cancellation-policy", "/accessibility", "/cancel-transaction", "/staging-login"];
/** API פתוח: התחברות/התנתקות, אימות המייל, שער ה-Staging, פניות ציבוריות ומשימות שרת */
const OPEN_API = ["/api/auth", "/api/email-verification", "/api/staging-gate", "/api/contact", "/api/cancel-request", "/api/password-reset", "/api/register", "/api/cron", "/api/csp-report"];
/** קבצים סטטיים מ-public ו-metadata */
const STATIC_FILE = /\.(png|jpe?g|svg|webp|gif|ico|txt|xml|webmanifest|woff2?)$/i;

const under = (pathname: string, base: string) => pathname === base || pathname.startsWith(`${base}/`);

export function isOpenDuringSignup(pathname: string, method: string): boolean {
  if (pathname.startsWith("/api/")) {
    // שמירת פרטי החובה עצמה. נתיבי המשנה של /api/profile אינם פתוחים
    if (pathname === "/api/profile" && method === "PUT") return true;
    return OPEN_API.some((base) => under(pathname, base));
  }
  return STATIC_FILE.test(pathname) || OPEN_PAGES.some((base) => under(pathname, base));
}

export type SignupState = {
  /** המסך שאליו יש להפנות, או null כשההרשמה הושלמה */
  redirectTo: typeof COMPLETE_PROFILE_PATH | typeof VERIFY_EMAIL_PATH | null;
  emailVerified: boolean;
};

export async function readSignupState(db: Pick<PrismaClient, "user">, userId: string): Promise<SignupState | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: {
      role: true, status: true, email: true, emailVerifiedAt: true, signupPending: true, passwordHash: true, createdAt: true,
      firstName: true, lastName: true, phone: true, idNumber: true, adultDeclaredAt: true, _count: { select: { oauthAccounts: true } },
    },
  });
  if (!user) return null;
  const emailVerified = !!user.emailVerifiedAt || !user.email;
  if (!isUnverifiedNewUser({ ...user, hasGoogleAccount: user._count.oauthAccounts > 0 })) return { redirectTo: null, emailVerified };
  // קודם אימות המייל (כשנדרש), ואחריו פרטי החובה
  return { redirectTo: emailVerified ? COMPLETE_PROFILE_PATH : VERIFY_EMAIL_PATH, emailVerified };
}
