import { NextResponse } from "next/server";
import { z } from "zod";
import { sendContactMessage } from "@/lib/notifications";
import { checkPublicForm } from "@/lib/form-guard";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";

const contactSchema = z
  .object({
    name: z.string().trim().max(80, "השם ארוך מדי").optional(),
    email: z
      .preprocess(
        (v) => (typeof v === "string" ? v.trim() : v),
        z.union([z.literal(""), z.string().email("כתובת אימייל לא תקינה").max(120)]),
      )
      .optional(),
    phone: z.string().trim().max(30, "מספר טלפון ארוך מדי").optional(),
    message: z.string().trim().max(2000, "ההודעה ארוכה מדי").optional(),
    // צ'קבוקס שלא מסומן לא נשלח בכלל מהטופס; מסומן נשלח כ-"on"
    marketingConsent: z.string().optional(),
    // שדה פיתיון נגד בוטים - משתמש אמיתי לא ימלא אותו
    website: z.string().optional(),
    // רגע פתיחת הטופס בדפדפן (הגנה מפני שליחה אוטומטית מהירה)
    startedAt: z.number().optional(),
  })
  .refine((d) => d.email || d.phone, { message: "יש להזין מספר טלפון או כתובת אימייל.", path: ["phone"] });

const CONTACT_SEND_FAILED_ERROR =
  "ההודעה לא נשלחה עקב תקלה זמנית. ניתן לנסות שוב בעוד מספר דקות, או לפנות אלינו ישירות בטלפון או בדוא\"ל המופיעים כאן.";

/**
 * טופס "צור קשר". המייל נשלח לפני מתן התשובה: הצלחה מוחזרת רק אם השליחה הצליחה, וכשל מוחזר כשגיאה ברורה
 * (ולא נבלע ברקע כמו קודם).
 */
export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) {
    return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  }
  const body = await request.json().catch(() => null);
  const parsed = contactSchema.safeParse(body);

  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });
  }

  const { website, startedAt, ...data } = parsed.data;
  const guard = checkPublicForm(request, { form: "contact", honeypot: website, startedAt });
  if (!guard.ok) {
    if (guard.bot) return NextResponse.json({ ok: true });
    return NextResponse.json({ error: guard.error }, { status: guard.status });
  }

  try {
    const { messageId } = await sendContactMessage({
      name: data.name || undefined,
      email: data.email || undefined,
      phone: data.phone || undefined,
      message: data.message || undefined,
      marketingConsent: !!data.marketingConsent,
    });
    console.info(`[contact] sent message ${messageId ?? "(no id)"}`);
  } catch (error) {
    console.error("[contact] failed to send message:", error);
    return NextResponse.json({ error: CONTACT_SEND_FAILED_ERROR }, { status: 503 });
  }

  return NextResponse.json({ ok: true });
}
