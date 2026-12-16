import { IDENTITY_CHANGE_MESSAGE } from "@/lib/identity-change";
import { NextResponse } from "next/server";
import { last9Digits } from "@/ivr/phone";
import { z } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import {
  adultDeclarationUpdate,
  findIdentityConflict,
  normalizeIdNumber,
  normalizePhone,
  profileFieldSchemas as fields,
} from "@/lib/profile";
import { notifyNewUserPending } from "@/lib/new-user-alert";
import { ensureCurrentLegalVersions, LEGAL_ACCEPTANCE_ERROR, recordRegistrationAcceptance, registrationAcceptanceRequired } from "@/lib/legal";

// השלמת פרטים להזמנה: כל השדות חובה. אין כאן פרטי אשראי: התשלום מתבצע בדף המאובטח של Grow בלבד.
// שדות כרטיס שנשלחים בידי לקוח ישן נזרקים ע"י הסכמה (z.object מסיר מפתחות לא מוכרים) ולא נשמרים.
const profileSchema = z.object({
  firstName: fields.firstName,
  lastName: fields.lastName,
  phone: fields.phone,
  idNumber: fields.idNumber,
  /** הצהרת 18+: חובה רק למשתמש שעדיין לא הצהיר (ראו adultDeclarationUpdate) */
  adultDeclaration: z.boolean().optional(),
  /** אישור התקנון ומדיניות הפרטיות: חובה רק למשתמש חדש שטרם אישר (ראו registrationAcceptanceRequired) */
  termsAccepted: z.boolean().optional(),
});

export async function PUT(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "יש להתחבר" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = profileSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });
  }

  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!user) {
    return NextResponse.json({ error: "יש להתחבר" }, { status: 401 });
  }

  const { firstName, lastName, phone, idNumber, adultDeclaration, termsAccepted } = parsed.data;
  // משתמש חדש (כולל אחרי הרשמה דרך Google) מאשר את התקנון ומדיניות הפרטיות בהשלמת הפרטים. משתמשים קיימים אינם נדרשים
  const legalRequired = await registrationAcceptanceRequired(user);
  if (legalRequired && termsAccepted !== true) {
    return NextResponse.json({ error: LEGAL_ACCEPTANCE_ERROR, code: "LEGAL_ACCEPTANCE_REQUIRED" }, { status: 400 });
  }
  // השלמת פרטים של לקוח (כולל אחרי הרשמה דרך Google) מחייבת הצהרת 18+ אם טרם תועדה. מנהלים אינם עוברים במסך הזה
  const declaration = user.role === "CLIENT" ? adultDeclarationUpdate(user, adultDeclaration) : ({ ok: true, data: null } as const);
  if (!declaration.ok) return NextResponse.json({ error: declaration.error }, { status: 400 });

  const normalizedPhone = normalizePhone(phone);
  const normalizedId = normalizeIdNumber(idNumber);

  // לקוח משנה בעצמו שם בלבד. טלפון ומספר זהות קיימים משתנים דרך ההנהלה (אחרי אימות). מילוי ראשון של פרט חסר נשאר כאן
  if (user.role === "CLIENT") {
    const phoneChanged = !!user.phone && (last9Digits(normalizedPhone) ?? normalizedPhone) !== (last9Digits(user.phone) ?? user.phone);
    const idChanged = !!user.idNumber && normalizedId !== normalizeIdNumber(user.idNumber);
    if (phoneChanged || idChanged) return NextResponse.json({ error: IDENTITY_CHANGE_MESSAGE, code: "IDENTITY_LOCKED" }, { status: 403 });
  }

  const conflict = await findIdentityConflict({ phone: normalizedPhone, idNumber: normalizedId }, user.id, { ignorePending: true });
  if (conflict) {
    return NextResponse.json({ error: conflict }, { status: 409 });
  }

  try {
    if (legalRequired) await ensureCurrentLegalVersions();
    const method = (await prisma.oAuthAccount.count({ where: { userId: user.id, provider: "google" } })) > 0 ? "GOOGLE" : "CREDENTIALS";
    await prisma.$transaction(async (tx) => {
      // הרשמה שטרם אומתה שתפסה את אותם פרטים (טלפון/ת"ז) נמחקת: מי שהוכיח זהות (Google) מקבל עדיפות
      await tx.user.deleteMany({
        where: { signupPending: true, id: { not: user.id }, OR: [{ phone: { endsWith: last9Digits(normalizedPhone) ?? normalizedPhone } }, { idNumber: normalizedId }] },
      });
      await tx.user.update({
        where: { id: user.id },
        data: {
          name: `${firstName} ${lastName}`,
          firstName,
          lastName,
          phone: normalizedPhone,
          idNumber: normalizedId,
          ...(declaration.data ?? {}),
        },
      });
      if (legalRequired) await recordRegistrationAcceptance({ userId: user.id, method }, tx);
    });
    // הרשמה דרך Google מסתיימת כאן (פרטים + תקנון + הצהרת 18+): רק עכשיו המשתמש מוכן לאישור מנהל. ההתראה חד-פעמית
    // (התחברות או השלמת פרטים חוזרת לא שולחות שוב), והיא אינה זורקת, כך שכשל בה אינו מכשיל את השמירה
    // רק אחרי שהכתובת אומתה: Google מהימן = מאומת כבר; אחרת ההתראה תישלח בסיום אימות הקוד (email-verification/verify)
    if (method === "GOOGLE" && user.role === "CLIENT" && user.status === "PENDING" && user.emailVerifiedAt) {
      await notifyNewUserPending({ userId: user.id, requestUrl: request.url });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[profile] failed to update user:", error);
    return NextResponse.json({ error: "שגיאה בשמירת הפרטים, נסה שוב" }, { status: 500 });
  }
}
