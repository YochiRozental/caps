/**
 * מדיניות אימות כתובת מייל (בלי מסד, ניתנת לבדיקה ישירה).
 *
 * - הרשמה עצמית שטרם אומתה (signupPending): לעולם אינה נכנסת, בלי קשר לדגל.
 * - לקוח ותיק ללא הוכחה (emailVerifiedAt=null): מחויב באימות חד-פעמי בהתחברות הבאה.
 * - מנהל פטור: חשבונות מנהל נוצרים ע"י מנהל/seed ואין לנעול אותם מחוץ למערכת בגלל תקלת מייל.
 * - חשבון בלי כתובת מייל (הוקם בטלפון/IVR): אין מה לאמת.
 * - מתג חירום: EMAIL_VERIFICATION_ENFORCED=false מבטל את החובה ללקוחות ותיקים בלבד (לא את חסימת הרשמה שטרם אומתה).
 */
export type VerificationSubject = {
  role: string;
  email: string | null;
  emailVerifiedAt: Date | null;
  signupPending?: boolean;
};

export function isVerificationEnforced(env: Record<string, string | undefined> = process.env): boolean {
  return (env.EMAIL_VERIFICATION_ENFORCED ?? "").trim().toLowerCase() !== "false";
}

export function mustVerifyEmail(user: VerificationSubject, env: Record<string, string | undefined> = process.env): boolean {
  if (!user.email || user.emailVerifiedAt) return false;
  if (user.signupPending) return true;
  return user.role === "CLIENT" && isVerificationEnforced(env);
}

/**
 * האם Google מהווה הוכחה מספקת לבעלות על הכתובת. email_verified חובה. בנוסף:
 *  - gmail.com / googlemail.com: Google היא ספק הכתובת עצמה, ולכן ההצהרה מהווה הוכחה.
 *  - חשבון Google Workspace: הצהרת `hd` (דומיין מארח) שזהה לדומיין הכתובת. הארגון הוא שמנהל את הכתובת.
 *  - כל כתובת אחרת (למשל חשבון Google שנפתח על כתובת Yahoo/דומיין חיצוני בלי Workspace): Google אימתה בעבר, אבל הבעלות בדומיין
 *    יכולה לעבור, ו-Google עצמה ממליצה לא להסתמך על כך. מחויבים בקוד אימות.
 */
export function isGoogleEmailTrusted(input: { email: string | null | undefined; emailVerified: boolean | undefined; hd?: string | null }): boolean {
  if (input.emailVerified !== true || !input.email) return false;
  const domain = input.email.trim().toLowerCase().split("@")[1];
  if (!domain) return false;
  if (domain === "gmail.com" || domain === "googlemail.com") return true;
  return !!input.hd && input.hd.trim().toLowerCase() === domain;
}

/** תגובת חסימה אחידה לפעולה עסקית של משתמש מחובר שכתובתו טרם אומתה (Google שאינו מהימן). נבדק מול ה-Session המרוענן מהמסד */
export const EMAIL_NOT_VERIFIED_BODY = { error: "יש לאמת את כתובת המייל לפני ביצוע הפעולה", code: "EMAIL_NOT_VERIFIED" } as const;
