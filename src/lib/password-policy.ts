import { z } from "zod";

/**
 * מדיניות סיסמאות לסיסמה חדשה בלבד (הרשמה, החלפה, הגדרה לחשבון Google, סיסמה שמנהל קובע). אינה חלה על התחברות:
 * משתמשים קיימים עם סיסמה ישנה וקצרה ממשיכים להתחבר כרגיל, והמדיניות תחול עליהם רק כשיחליפו סיסמה.
 * לפי ההמלצות המקובלות (NIST SP 800-63B): אורך מינימלי, תקרה סבירה, חסימת סיסמאות נפוצות/טריוויאליות, ובלי
 * כללי הרכב מאולצים.
 */
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON = new Set([
  "12345678", "123456789", "1234567890", "87654321", "11111111", "00000000", "password", "password1", "passw0rd",
  "qwertyui", "qwerty123", "abcd1234", "abcdefgh", "iloveyou", "11223344", "12341234", "1q2w3e4r", "admin123",
  "letmein1", "welcome1", "sisma123", "shalom12", "a1234567",
]);

/** מחזיר הודעת שגיאה בעברית, או null אם הסיסמה עומדת במדיניות */
export function passwordPolicyError(password: string, context: { email?: string | null } = {}): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return `הסיסמה חייבת להכיל לפחות ${PASSWORD_MIN_LENGTH} תווים`;
  if (password.length > PASSWORD_MAX_LENGTH) return `הסיסמה ארוכה מדי (עד ${PASSWORD_MAX_LENGTH} תווים)`;
  if (/^(.)\1+$/.test(password)) return "הסיסמה אינה יכולה להיות תו אחד שחוזר על עצמו";
  if (COMMON.has(password.toLowerCase())) return "הסיסמה נפוצה מדי. יש לבחור סיסמה אחרת";
  if (/^\d+$/.test(password) && isSequential(password)) return "הסיסמה אינה יכולה להיות רצף ספרות";
  const email = context.email?.trim().toLowerCase();
  if (email && (password.toLowerCase() === email || password.toLowerCase() === email.split("@")[0])) {
    return "הסיסמה אינה יכולה להיות זהה לכתובת האימייל";
  }
  return null;
}

function isSequential(digits: string): boolean {
  const up = "01234567890123456789";
  const down = "98765432109876543210";
  return up.includes(digits) || down.includes(digits);
}

/** סכמת zod לסיסמה חדשה (ללא הקשר אימייל; בדיקת האימייל נעשית בנפרד ב-passwordPolicyError) */
export const newPasswordSchema = z.string().superRefine((value, ctx) => {
  const error = passwordPolicyError(value);
  if (error) ctx.addIssue({ code: "custom", message: error });
});
