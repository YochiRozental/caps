import bcrypt from "bcryptjs";

const SALT_ROUNDS = 12;

/**
 * hash תקין (עלות 12) של סיסמה אקראית שאיש אינו מכיר. משמש כשאין משתמש/סיסמה להשוואה, כדי שזמן התגובה יהיה זהה
 * (מניעת User Enumeration לפי זמני תגובה).
 */
const DUMMY_HASH = "$2b$12$O37lKGlPqnboeCSjM2cruukyi27OSZkaV7CxBchr8vfcDpgfFekZa";

export function hashPassword(password: string) {
  return bcrypt.hash(password, SALT_ROUNDS);
}

/**
 * חשבון Google בלבד (passwordHash=null) או משתמש שאינו קיים לעולם לא עובר אימות סיסמה.
 * גם במקרים האלה מתבצעת השוואת bcrypt מלאה מול hash דמה, כדי שהזמן לא יחשוף אם החשבון קיים או מאפשר סיסמה.
 */
export async function verifyPassword(password: string, passwordHash: string | null | undefined) {
  if (!passwordHash) {
    await bcrypt.compare(password, DUMMY_HASH);
    return false;
  }
  return bcrypt.compare(password, passwordHash);
}
