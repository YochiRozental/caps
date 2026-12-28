/** כללי קוד הכניסה, משותפים לשרת ולמסך הניהול (בלי תלות במסד) */
export const ENTRY_CODE_MAX_LENGTH = 20;
export const ENTRY_CODE_HINT = "ספרות, אותיות באנגלית, # ו-*";

/** null = תקין. מחרוזת ריקה תקינה ומשמעה מחיקת הקוד. אותיות גדולות וקטנות נשמרות כפי שהוקלדו */
export function entryCodeProblem(code: string): string | null {
  if (code.length > ENTRY_CODE_MAX_LENGTH) return `הקוד יכול להכיל עד ${ENTRY_CODE_MAX_LENGTH} תווים`;
  if (!/^[0-9A-Za-z#*]*$/.test(code)) return `הקוד יכול להכיל ${ENTRY_CODE_HINT} בלבד`;
  return null;
}
