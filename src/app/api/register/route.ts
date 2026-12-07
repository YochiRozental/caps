import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { newPasswordSchema, passwordPolicyError } from "@/lib/password-policy";
import { ADULT_DECLARATION_ERROR } from "@/lib/profile";
import { notifyNewUserPending } from "@/lib/new-user-alert";
import { ensureCurrentLegalVersions, LEGAL_ACCEPTANCE_ERROR, recordRegistrationAcceptance } from "@/lib/legal";
import {
  findIdentityConflict,
  normalizeIdNumber,
  normalizePhone,
  profileFieldSchemas as fields,
} from "@/lib/profile";

// כל שדות ההרשמה הם שדות חובה. פרטי אשראי אינם חלק מההרשמה — יוזנו בהשלמת פרטים להזמנה.
// שדות כרטיס שנשלחים בידי לקוח ישן נזרקים ע"י הסכמה ולא נשמרים.
const registerSchema = z.object({
  firstName: fields.firstName,
  lastName: fields.lastName,
  email: z.string().trim().email("כתובת אימייל לא תקינה"),
  phone: fields.phone,
  idNumber: fields.idNumber,
  password: newPasswordSchema,
  /** הצהרת בן 18 ומעלה: חובה, נאכפת בשרת (לא רק בתיבת הסימון) */
  adultDeclaration: z.literal(true, { error: ADULT_DECLARATION_ERROR }),
  /** אישור התקנון וקריאת מדיניות הפרטיות: חובה, נאכף ונשמר בשרת (גרסה, משתמש ומועד) */
  termsAccepted: z.literal(true, { error: LEGAL_ACCEPTANCE_ERROR }),
});

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" },
      { status: 400 }
    );
  }

  const { firstName, lastName, email, phone, idNumber, password } = parsed.data;
  const normalizedEmail = email.toLowerCase();
  const policyError = passwordPolicyError(password, { email: normalizedEmail });
  if (policyError) return NextResponse.json({ error: policyError }, { status: 400 });
  const normalizedPhone = normalizePhone(phone);
  const normalizedId = normalizeIdNumber(idNumber);

  const existing = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (existing) {
    return NextResponse.json({ error: "כתובת האימייל כבר רשומה במערכת" }, { status: 409 });
  }

  const conflict = await findIdentityConflict({ phone: normalizedPhone, idNumber: normalizedId });
  if (conflict) {
    return NextResponse.json({ error: conflict }, { status: 409 });
  }

  const passwordHash = await hashPassword(password);

  try {
    // הגרסאות נרשמות לפני הטרנזקציה, כך שבתוכה אין יצירה שעלולה להיכשל על ייחודיות
    await ensureCurrentLegalVersions();
    const user = await prisma.$transaction(async (tx) => {
      const created = await tx.user.create({
      data: {
        name: `${firstName} ${lastName}`,
        firstName,
        lastName,
        email: normalizedEmail,
        phone: normalizedPhone,
        idNumber: normalizedId,
        passwordHash,
        adultDeclaredAt: new Date(),
        adultDeclarationSource: "REGISTER",
      },
      });
      await recordRegistrationAcceptance({ userId: created.id, method: "CREDENTIALS" }, tx);
      return created;
    });

    // התראה למנהל: כשל בה אינו מכשיל את ההרשמה (הפונקציה אינה זורקת, וכשל נשמר לניסיון חוזר)
    await notifyNewUserPending({ userId: user.id, requestUrl: request.url });
    return NextResponse.json({ id: user.id, email: user.email }, { status: 201 });
  } catch (error) {
    console.error("[register] failed to create user:", error);
    return NextResponse.json({ error: "שגיאה בשמירת הפרטים, נסה שוב" }, { status: 500 });
  }
}
