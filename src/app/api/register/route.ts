import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { clientIp } from "@/lib/client-ip";
import { consumeWindowedQuota } from "@/lib/db-rate-limit";
import { hashPassword } from "@/lib/password";
import { newPasswordSchema, passwordPolicyError } from "@/lib/password-policy";
import { ADULT_DECLARATION_ERROR, normalizeIdNumber, normalizePhone, profileFieldSchemas as fields } from "@/lib/profile";
import { LEGAL_ACCEPTANCE_ERROR } from "@/lib/legal";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { discardPendingRegistration, createPendingRegistration } from "@/lib/registration";
import { sendVerificationCode } from "@/lib/email-verification-flow";
import { normalizeEmail, verifyEmailSubject, verifyIpSubject } from "@/lib/email-verification";
import { isEmailConfigured } from "@/lib/email";
import { isIndexableSite } from "@/lib/site";
import { sendRegistrationAttemptNotice } from "@/lib/notifications";

// כל שדות ההרשמה הם שדות חובה. פרטי אשראי אינם חלק מההרשמה — יוזנו בהשלמת פרטים להזמנה.
// שדות כרטיס שנשלחים בידי לקוח ישן נזרקים ע"י הסכמה ולא נשמרים.
const registerSchema = z.object({
  firstName: fields.firstName,
  lastName: fields.lastName,
  email: z.string().trim().email("כתובת אימייל לא תקינה").max(120),
  phone: fields.phone,
  idNumber: fields.idNumber,
  password: newPasswordSchema,
  /** הצהרת בן 18 ומעלה: חובה, נאכפת בשרת (לא רק בתיבת הסימון) */
  adultDeclaration: z.literal(true, { error: ADULT_DECLARATION_ERROR }),
  /** אישור התקנון וקריאת מדיניות הפרטיות: חובה, נאכף ונשמר בשרת (גרסה, משתמש ומועד) */
  termsAccepted: z.literal(true, { error: LEGAL_ACCEPTANCE_ERROR }),
});

/** תקרות הרשמה בחלון שעה, במסד (שורדות restart): לפי IP, לפי כתובת מייל, וכללית (רשת ביטחון נגד הצפת קודי אימות) */
export const REGISTER_LIMITS = {
  ip: { max: 10, windowMs: 60 * 60_000 },
  email: { max: 5, windowMs: 60 * 60_000 },
} as const;

/** תשובה אחידה: כתובת חדשה וכתובת שכבר רשומה נראות זהות לגמרי למבקש (מניעת User Enumeration) */
const GENERIC_OK = { ok: true, verificationRequired: true } as const;

export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) {
    return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  }
  const parsed = registerSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });
  }

  const { firstName, lastName, email, phone, idNumber, password } = parsed.data;
  const normalizedEmail = normalizeEmail(email);
  const policyError = passwordPolicyError(password, { email: normalizedEmail, role: "CLIENT" });
  if (policyError) return NextResponse.json({ error: policyError }, { status: 400 });

  // בלי ספק מייל אין דרך לשלוח קוד: כשל מפורש לפני יצירת חשבון (לא משאירים חשבון תקוע)
  if (!isEmailConfigured()) {
    console.error("[register] email provider is not configured; cannot send verification codes");
    return NextResponse.json({ error: "ההרשמה אינה זמינה כרגע. ניתן לפנות אלינו בטלפון או בדוא\"ל." }, { status: 503 });
  }

  // הגבלות לפני כל עבודה יקרה (bcrypt) או שליחת מייל. אינן תלויות בשאלה אם הכתובת רשומה
  const ip = clientIp(request.headers);
  const tooMany = NextResponse.json({ error: "נשלחו בקשות רבות בזמן קצר. נא לנסות שוב מאוחר יותר." }, { status: 429 });
  try {
    if (!(await consumeWindowedQuota(prisma, { scope: "REGISTER_IP", subject: verifyIpSubject(ip), ...REGISTER_LIMITS.ip }))) return tooMany;
    if (!(await consumeWindowedQuota(prisma, { scope: "REGISTER_EMAIL", subject: verifyEmailSubject(normalizedEmail), ...REGISTER_LIMITS.email }))) return tooMany;
  } catch (error) {
    console.error("[register] rate limit check failed:", error instanceof Error ? error.name : "unknown");
    return NextResponse.json({ error: "אירעה שגיאה. נסו שוב בעוד רגע." }, { status: 503 });
  }

  // ה-hash מחושב תמיד, גם כשהכתובת כבר רשומה: זמן התגובה זהה
  const passwordHash = await hashPassword(password);

  try {
    const result = await createPendingRegistration(prisma, {
      firstName,
      lastName,
      email: normalizedEmail,
      phone: normalizePhone(phone),
      idNumber: normalizeIdNumber(idNumber),
      passwordHash,
    });

    if (result.kind === "conflict") return NextResponse.json({ error: result.error }, { status: 409 });

    if (result.kind === "exists") {
      // הודעה לבעל הכתובת (לא למבקש), פעם בשעה לכל היותר. נשלחת לפני התשובה, כמו קוד האימות במסלול הרגיל, כדי שזמן התגובה יהיה דומה
      try {
        if (await consumeWindowedQuota(prisma, { scope: "REGISTER_NOTICE", subject: verifyEmailSubject(normalizedEmail), max: 1, windowMs: 60 * 60_000 })) {
          await sendRegistrationAttemptNotice(normalizedEmail);
        }
      } catch (error) {
        console.error("[register] notice failed:", error instanceof Error ? error.name : "unknown");
      }
      return NextResponse.json(GENERIC_OK, { status: 201 });
    }

    // קוד האימות נשלח לפני התשובה: הצלחה מוחזרת רק אם המייל יצא. כשל = מוחקים את ההרשמה, כדי לא להשאיר חשבון תקוע
    const sent = await sendVerificationCode(prisma, { userId: result.userId, email: normalizedEmail, ip });
    if (sent.outcome !== "sent") {
      await discardPendingRegistration(prisma, result.userId);
      // בסביבות בדיקה בלבד (לא Production): הסבר מפורש כשהנמען אינו ברשימת ההיתרים. ב-Production הכשל הזה אינו אפשרי
      if (sent.outcome === "send_failed" && sent.reason === "recipient_not_allowed" && !isIndexableSite()) {
        return NextResponse.json({ error: "סביבת בדיקות: אפשר לשלוח מיילים רק לכתובות שברשימת ההיתרים (EMAIL_STAGING_ALLOWLIST) ול-info@caps.co.il." }, { status: 503 });
      }
      return NextResponse.json({ error: "לא הצלחנו לשלוח את קוד האימות. נא לנסות שוב בעוד מספר דקות." }, { status: 503 });
    }
    return NextResponse.json(GENERIC_OK, { status: 201 });
  } catch (error) {
    console.error("[register] failed to create user:", error instanceof Error ? error.name : error);
    return NextResponse.json({ error: "שגיאה בשמירת הפרטים, נסה שוב" }, { status: 500 });
  }
}
