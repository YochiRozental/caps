import type { PrismaClient } from "@/generated/prisma/client";
import { Prisma } from "@/generated/prisma/client";
import { last9Digits } from "@/ivr/phone";
import { NAME_PENDING } from "@/lib/name-pending";
import { ensureCurrentLegalVersions, recordRegistrationAcceptance } from "@/lib/legal";

export type PendingRegistration = {
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  idNumber: string;
  passwordHash: string;
};

export type RegistrationResult =
  | { kind: "created"; userId: string }
  /** הכתובת שייכת לחשבון מאומת או ותיק: אין יוצרים ואין דורסים. הקורא מחזיר תשובה אחידה ושולח הודעה לבעל הכתובת */
  | { kind: "exists" }
  | { kind: "conflict"; error: string };

export const PHONE_TAKEN = "מספר הפלאפון כבר רשום במערכת";
export const ID_TAKEN = "מספר הזהות כבר רשום במערכת";

/**
 * יוצר הרשמה עצמית ממתינה לאימות (signupPending). כללי אבטחה:
 *  - כתובת של חשבון מאומת/ותיק (signupPending=false): לעולם לא נדרס ולא משתנה (גם לא הסיסמה שלו).
 *  - כתובת של הרשמה שטרם אומתה: הרשומה הקודמת נמחקת ונוצרת חדשה. מי שאינו בעל הכתובת לא יכול "לתפוס" אותה ולהשאיר סיסמה
 *    שלו על החשבון: החשבון נוצר מחדש עם הסיסמה של מי שהוכיח את הבעלות ע"י הקוד, ורק אחרי האימות.
 *  - הרשמות שטרם אומתו אינן חוסמות טלפון/ת"ז של אחרים (נמחקות), כדי שאי אפשר יהיה לתפוס מראש פרטים של אדם אחר.
 *  - טלפון / ת"ז של חשבון קיים: שגיאה כמו קודם.
 * ללא אימות מייל אין כניסה: ראו mustVerifyEmail. התראת מנהל נשלחת רק אחרי האימות.
 */
export async function createPendingRegistration(db: PrismaClient, input: PendingRegistration): Promise<RegistrationResult> {
  const phoneTail = last9Digits(input.phone) ?? input.phone;
  // הגרסאות נרשמות לפני הטרנזקציה, כך שבתוכה אין יצירה שעלולה להיכשל על ייחודיות
  await ensureCurrentLegalVersions(db);
  try {
    return await db.$transaction(async (tx) => {
      const existing = await tx.user.findUnique({ where: { email: input.email }, select: { id: true, signupPending: true } });
      if (existing && !existing.signupPending) return { kind: "exists" as const };

      await tx.user.deleteMany({
        where: { signupPending: true, OR: [{ email: input.email }, { phone: { endsWith: phoneTail } }, { idNumber: input.idNumber }] },
      });
      if (await tx.user.findFirst({ where: { phone: { endsWith: phoneTail } }, select: { id: true } })) return { kind: "conflict" as const, error: PHONE_TAKEN };
      if (await tx.user.findFirst({ where: { idNumber: input.idNumber }, select: { id: true } })) return { kind: "conflict" as const, error: ID_TAKEN };

      const user = await tx.user.create({
        data: {
          name: `${input.firstName} ${input.lastName}`,
          firstName: input.firstName,
          lastName: input.lastName,
          email: input.email,
          phone: input.phone,
          idNumber: input.idNumber,
          passwordHash: input.passwordHash,
          signupPending: true,
          adultDeclaredAt: new Date(),
          adultDeclarationSource: "REGISTER",
        },
        select: { id: true },
      });
      await recordRegistrationAcceptance({ userId: user.id, method: "CREDENTIALS" }, tx as unknown as PrismaClient);
      return { kind: "created" as const, userId: user.id };
    });
  } catch (e) {
    // בקשות מקבילות לאותו מייל/טלפון/ת"ז: אחת מנצחת, האחרת מקבלת תשובת "קיים"
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { kind: "exists" };
    throw e;
  }
}

/** שליחת הקוד נכשלה אחרי יצירת ההרשמה: מוחקים אותה (רק אם עדיין ממתינה), כדי לא להשאיר חשבון תקוע שאי אפשר לאמת */
export async function discardPendingRegistration(db: PrismaClient, userId: string) {
  await db.user.deleteMany({ where: { id: userId, signupPending: true } });
}

/**
 * הרשמה בטלפון: בלי מייל ובלי מגדר (ההנהלה קובעת), ממתינה לאישור. כל טלפון או זהות שכבר קיימים במסד, גם בהרשמה
 * שלא אומתה: לא נוצר, לא מקושר ולא נמחק דבר (ה5). השם נשמר כהקלטות בלבד, וההנהלה מקלידה אותו באישור.
 */
export async function createPhoneRegistration(
  db: PrismaClient,
  input: {
    phone: string;
    idNumber: string;
    passwordHash: string;
    nameRecordings: { reference: string; detail: string; recordingPath: string }[];
  },
): Promise<{ kind: "created"; userId: string } | { kind: "exists"; phoneMatchUserId?: string; idMatchUserId?: string }> {
  const phoneTail = last9Digits(input.phone) ?? input.phone;
  /** איזה פרט תפוס ועל ידי מי, להנהלה בלבד; המתקשר לא שומע את ההבדל */
  const matches = async (tx: Pick<PrismaClient, "user">) => {
    const byPhone = await tx.user.findFirst({ where: { phone: { endsWith: phoneTail } }, select: { id: true } });
    const byId = await tx.user.findFirst({ where: { idNumber: input.idNumber }, select: { id: true } });
    return { phoneMatchUserId: byPhone?.id, idMatchUserId: byId?.id };
  };
  await ensureCurrentLegalVersions(db);
  try {
    return await db.$transaction(async (tx) => {
      const taken = await matches(tx);
      if (taken.phoneMatchUserId || taken.idMatchUserId) return { kind: "exists" as const, ...taken };
      const user = await tx.user.create({
        data: {
          name: NAME_PENDING,
          lineInquiries: { create: input.nameRecordings.map((r) => ({ ...r, kind: "REGISTRATION_NAME", callerPhone: input.phone })) },
          phone: input.phone,
          idNumber: input.idNumber,
          passwordHash: input.passwordHash,
          adultDeclaredAt: new Date(),
          adultDeclarationSource: "PHONE",
        },
        select: { id: true },
      });
      await recordRegistrationAcceptance({ userId: user.id, method: "PHONE" }, tx as unknown as PrismaClient);
      return { kind: "created" as const, userId: user.id };
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return { kind: "exists", ...(await matches(db)) };
    throw e;
  }
}
