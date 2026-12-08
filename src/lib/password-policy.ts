import { z } from "zod";

/**
 * מדיניות סיסמאות לסיסמה חדשה בלבד (הרשמה, החלפה, הגדרה לחשבון Google, סיסמה שמנהל קובע). אינה חלה על התחברות:
 * משתמשים קיימים עם סיסמה ישנה וקצרה ממשיכים להתחבר כרגיל, והמדיניות תחול עליהם רק כשיחליפו סיסמה.
 * לפי ההמלצות המקובלות (NIST SP 800-63B): אורך מינימלי, תקרה סבירה, חסימת סיסמאות נפוצות/טריוויאליות, ובלי
 * כללי הרכב מאולצים.
 */
/** מנהלים (והגדרה ללא הקשר תפקיד): מדיניות מחמירה. לקוחות רגילים: מינימום 6 תווים (גם סיסמה של 6 ספרות), בלי הגבלה על סיסמאות ארוכות */
export const PASSWORD_MIN_LENGTH = 10;
export const CLIENT_PASSWORD_MIN_LENGTH = 6;
export const PASSWORD_MAX_LENGTH = 128;

const COMMON = new Set([
  "12345678", "123456789", "1234567890", "12345678901", "87654321", "11111111", "00000000", "password", "password1", "password12", "password123",
  "passw0rd", "p@ssw0rd", "p@ssword", "qwertyui", "qwertyuiop", "qwerty123", "qwerty1234", "abcd1234", "abcde12345", "abcdefgh", "abcdefghij",
  "iloveyou", "iloveyou1", "11223344", "12341234", "1q2w3e4r", "1q2w3e4r5t", "admin123", "admin1234", "administrator", "letmein1", "letmein123",
  "welcome1", "welcome123", "sisma123", "sisma1234", "shalom12", "shalom123", "shalom1234", "a1234567", "a123456789", "aa123456", "aa1234567",
  "asdfghjkl", "asdfghjk1", "zxcvbnm123", "monkey123", "dragon123", "football1", "baseball1", "sunshine1", "princess1", "superman1",
  "israel123", "israel1234", "israel2020", "israel2024", "israel2025", "israel2026", "yerushalayim", "hakapsula", "capsula123", "caps12345", "capsule123",
  // סיסמאות קצרות נפוצות (רלוונטי ללקוחות, שמותר להם מינימום 6 תווים)
  "123456", "1234567", "654321", "7654321", "111111", "000000", "123123", "112233", "121212", "666666", "696969", "123321", "159753", "123654", "102030",
  "qwerty", "qwerty1", "abc123", "abcabc", "123abc", "123qwe", "qazwsx", "asdasd", "asdfgh", "zxcvbn", "passw0rd", "secret", "letmein", "welcome", "shalom", "israel",
  "dragon", "monkey", "master", "login1", "admin1", "admin12", "capsula", "hakapsula",
  "0123456789", "9876543210", "1234512345", "123123123", "1231231231", "123456abc", "abc123456", "abc1234567", "q1w2e3r4t5", "1qaz2wsx3edc",
]);

/** מחזיר הודעת שגיאה בעברית, או null אם הסיסמה עומדת במדיניות */
export function passwordPolicyError(password: string, context: { email?: string | null; role?: "CLIENT" | "ADMIN" } = {}): string | null {
  // ללא תפקיד מפורש: מחמיר (ברירת מחדל בטוחה). רק "CLIENT" מפורש מקבל את המינימום המוקל
  const min = context.role === "CLIENT" ? CLIENT_PASSWORD_MIN_LENGTH : PASSWORD_MIN_LENGTH;
  if (password.length < min) return `הסיסמה חייבת להכיל לפחות ${min} תווים`;
  if (password.length > PASSWORD_MAX_LENGTH) return `הסיסמה ארוכה מדי (עד ${PASSWORD_MAX_LENGTH} תווים)`;
  if (/^(.)\1+$/.test(password)) return "הסיסמה אינה יכולה להיות תו אחד שחוזר על עצמו";
  if (/^(.{1,4})\1+$/.test(password)) return "הסיסמה אינה יכולה להיות תבנית שחוזרת על עצמה";
  if (COMMON.has(password.toLowerCase())) return "הסיסמה נפוצה מדי. יש לבחור סיסמה אחרת";
  if (/^\d+$/.test(password) && isSequential(password)) return "הסיסמה אינה יכולה להיות רצף ספרות";
  const email = context.email?.trim().toLowerCase();
  if (email && (password.toLowerCase() === email || password.toLowerCase() === email.split("@")[0])) {
    return "הסיסמה אינה יכולה להיות זהה לכתובת האימייל";
  }
  return null;
}

/** רצף ספרות / אותיות עוקבות ("abcdefghij") */
function isSequential(digits: string): boolean {
  const up = "01234567890123456789";
  const down = "98765432109876543210";
  return up.includes(digits) || down.includes(digits);
}

/**
 * סכמת zod לסיסמה חדשה של לקוח (מינימום מוקל). בדיקת האימייל והחמרה למנהל נעשות בנפרד ב-passwordPolicyError עם התפקיד האמיתי של
 * המשתמש מהמסד: מנהל חייב לעבור גם את המדיניות המחמירה.
 */
export const newPasswordSchema = z.string().superRefine((value, ctx) => {
  const error = passwordPolicyError(value, { role: "CLIENT" });
  if (error) ctx.addIssue({ code: "custom", message: error });
});
