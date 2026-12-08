import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { last9Digits } from "@/ivr/phone";
import { isValidIsraeliId, isValidIsraeliPhone } from "@/lib/validators";

export const digitsOnly = (value: string) => value.replace(/\D/g, "");
export const normalizePhone = (value: string) => digitsOnly(value).replace(/^972/, "0");
export const normalizeIdNumber = (value: string) => digitsOnly(value).padStart(9, "0");

/** כללי התקינות של שדות הפרופיל — משותפים להרשמה (אופציונלי) ולהשלמת פרטים (חובה) */
export const profileFieldSchemas = {
  firstName: z.string().trim().min(2, "יש להזין שם פרטי"),
  lastName: z.string().trim().min(2, "יש להזין שם משפחה"),
  phone: z.string().trim().refine(isValidIsraeliPhone, "מספר פלאפון לא תקין"),
  idNumber: z.string().trim().refine(isValidIsraeliId, "מספר זהות לא תקין"),
};

/** לקוח (לא מנהל) שעדיין אין לו הצהרת 18+ מתועדת. אובייקט בלי השדה (קורא ישן) אינו נחשב חסר */
export function needsAdultDeclaration(user: { adultDeclaredAt?: Date | null; role?: string }): boolean {
  return "adultDeclaredAt" in user && !user.adultDeclaredAt && user.role !== "ADMIN";
}

export const ADULT_DECLARATION_ERROR = "יש לאשר שאני בן/בת 18 ומעלה";

/**
 * הצהרת גיל 18+ בהשלמת פרטים (למשל אחרי הרשמה דרך Google): חובה רק כשלמשתמש עדיין אין הצהרה מתועדת.
 * מחזיר את נתוני ההצהרה לשמירה, null אם כבר הוצהר, או שגיאה.
 */
export function adultDeclarationUpdate(
  user: { adultDeclaredAt: Date | null },
  declared: unknown,
  now: Date = new Date()
): { ok: true; data: { adultDeclaredAt: Date; adultDeclarationSource: string } | null } | { ok: false; error: string } {
  if (user.adultDeclaredAt) return { ok: true, data: null };
  if (declared !== true) return { ok: false, error: ADULT_DECLARATION_ERROR };
  return { ok: true, data: { adultDeclaredAt: now, adultDeclarationSource: "PROFILE" } };
}

/** שדה שמותר להשאיר ריק: מחרוזת ריקה נחשבת כלא הוזן */
export const optionalField = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), schema.optional());

export type BookingDetails = {
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  idNumber: string | null;
  gender: "MALE" | "FEMALE" | null;
  /** הצהרת 18+ (לקוח בלבד). חסרה = נדרשת לפני הזמנה/רכישה חדשה; אינה חוסמת התחברות, צפייה או ביטול */
  adultDeclaredAt?: Date | null;
  role?: string;
};

/** פרטי אשראי אינם חלק מהפרופיל: התשלום מתבצע בדף המאובטח של Grow בלבד, והאתר אינו קולט או שומר פרטי כרטיס */
export type MissingField = "firstName" | "lastName" | "phone" | "idNumber" | "gender" | "adultDeclaration";

/** השדות שחסרים או אינם תקינים כדי שאפשר יהיה להזמין חדר (ריק = ההזמנה מותרת) */
export function getMissingBookingDetails(user: BookingDetails): MissingField[] {
  const missing: MissingField[] = [];
  if (!user.firstName?.trim()) missing.push("firstName");
  if (!user.lastName?.trim()) missing.push("lastName");
  if (!user.phone || !isValidIsraeliPhone(user.phone)) missing.push("phone");
  if (!user.idNumber || !isValidIsraeliId(user.idNumber)) missing.push("idNumber");
  if (!user.gender) missing.push("gender");
  if (needsAdultDeclaration(user)) missing.push("adultDeclaration");
  return missing;
}

/** קוד חסימה כללי: הגדרת חשבון פנימית טרם הושלמה (בלי לחשוף לאיזה שדה הכוונה) */
export const ACCOUNT_SETUP_PENDING = "ACCOUNT_SETUP_PENDING";

/**
 * מגדר הוא שדה פנימי שמוגדר ע"י מנהל בלבד. לקוח אינו רואה ואינו ממלא אותו, ולכן הוא לעולם אינו מופיע ברשימת
 * "פרטים להשלמה" שנשלחת ללקוח. הדרישה העסקית נשמרת: בלי מגדר אין הזמנה (ראו getMissingBookingDetails)
 */
export function splitMissingForClient(missing: MissingField[]): { clientMissing: Exclude<MissingField, "gender">[]; internalPending: boolean } {
  return {
    clientMissing: missing.filter((f): f is Exclude<MissingField, "gender"> => f !== "gender"),
    internalPending: missing.includes("gender"),
  };
}

/** תגובת חסימה אחידה להזמנה: null כשהכול תקין. אינה מכילה את שם השדה הפנימי */
export function bookingBlockBody(user: BookingDetails): { error: string; code: string; missing?: string[] } | null {
  const { clientMissing, internalPending } = splitMissingForClient(getMissingBookingDetails(user));
  if (clientMissing.length > 0) return { error: "יש להשלים את פרטי החשבון לפני הזמנת קליניקה", code: "PROFILE_INCOMPLETE", missing: clientMissing };
  if (internalPending) return { error: "החשבון שלך עדיין בהגדרה. יש לפנות להנהלה להשלמת ההגדרה לפני הזמנה", code: ACCOUNT_SETUP_PENDING };
  return null;
}

export const GENDER_REQUIRED_FOR_APPROVAL_ERROR = "יש להגדיר מגדר לפני אישור המשתמש";

/** מגדר תקין (בלי ברירת מחדל): רק MALE / FEMALE */
export function isValidGender(value: unknown): value is "MALE" | "FEMALE" {
  return value === "MALE" || value === "FEMALE";
}

/**
 * אישור לקוח (PENDING/BLOCKED -> APPROVED, או יצירה כמאושר) מחייב מגדר מוגדר: הערך שנשלח בבקשה, ואם לא נשלח - הערך הקיים.
 * מנהלים פטורים. מחזיר הודעת שגיאה או null
 */
export function approvalGenderError(input: { role: string; existingGender?: string | null; incomingGender?: unknown }): string | null {
  if (input.role !== "CLIENT") return null;
  const effective = input.incomingGender !== undefined ? input.incomingGender : input.existingGender;
  return isValidGender(effective) ? null : GENDER_REQUIRED_FOR_APPROVAL_ERROR;
}

/** בודק שפלאפון / ת"ז אינם שייכים למשתמש אחר. מחזיר הודעת שגיאה או null */
export async function findIdentityConflict(
  { phone, idNumber }: { phone?: string; idNumber?: string },
  excludeUserId?: string,
  /** הרשמה עצמית שטרם אומתה אינה נחשבת תפוסה (היא נמחקת כשהפרטים נשמרים), כדי שאי אפשר יהיה לתפוס מראש פרטים של אדם אחר */
  options: { ignorePending?: boolean } = {}
): Promise<string | null> {
  const notSelf = { ...(excludeUserId ? { id: { not: excludeUserId } } : {}), ...(options.ignorePending ? { signupPending: false } : {}) };

  if (phone) {
    const phoneTaken = await prisma.user.findFirst({
      where: { ...notSelf, phone: { endsWith: last9Digits(phone) ?? phone } },
    });
    if (phoneTaken) return "מספר הפלאפון כבר רשום במערכת";
  }

  if (idNumber) {
    const idTaken = await prisma.user.findFirst({ where: { ...notSelf, idNumber } });
    if (idTaken) return "מספר הזהות כבר רשום במערכת";
  }

  return null;
}
