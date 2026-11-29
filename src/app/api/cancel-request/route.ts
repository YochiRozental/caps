import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { auth } from "@/auth";
import { sendCancellationRequest } from "@/lib/notifications";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { CANCEL_TRANSACTION_TYPES } from "@/lib/cancel-request";
import { checkPublicForm } from "@/lib/form-guard";

/**
 * טופס "ביטול עסקה" הציבורי. פתוח גם למשתמש שאינו מחובר. מעביר את הבקשה להנהלה בדוא"ל ומחזיר לפונה מספר פנייה ומועד
 * מסירה. אינו מבטל הזמנה, אינו יוצר החזר ואינו משנה דבר במסד: הטיפול בבקשה נעשה ידנית לפי מדיניות הביטולים.
 */

const schema = z.object({
  name: z.string().trim().min(2, "יש להזין שם מלא").max(80, "השם ארוך מדי"),
  phone: z.string().trim().min(9, "יש להזין מספר טלפון").max(30, "מספר טלפון ארוך מדי"),
  email: z.union([z.literal(""), z.string().trim().email("כתובת אימייל לא תקינה").max(120)]).optional(),
  transactionType: z.enum(CANCEL_TRANSACTION_TYPES, { error: "יש לבחור את סוג העסקה" }),
  details: z.string().trim().min(3, "יש לפרט את העסקה (למשל מועד ההזמנה או מספרה)").max(1000, "הפירוט ארוך מדי"),
  reason: z.string().trim().max(1000, "הטקסט ארוך מדי").optional(),
  // שדה פיתיון נגד בוטים - משתמש אמיתי לא ימלא אותו
  website: z.string().optional(),
  // רגע פתיחת הטופס בדפדפן (הגנה מפני שליחה אוטומטית מהירה)
  startedAt: z.number().optional(),
});

export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) {
    return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.issues[0]?.message ?? "נתונים לא תקינים" }, { status: 400 });
  }
  const { website, startedAt, ...data } = parsed.data;
  const guard = checkPublicForm(request, { form: "cancel-request", honeypot: website, startedAt });
  if (!guard.ok && !guard.bot) return NextResponse.json({ error: guard.error }, { status: guard.status });
  const receivedAt = new Date();
  const reference = `C-${receivedAt.toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex").toUpperCase()}`;
  if (!guard.ok) return NextResponse.json({ reference, receivedAt: receivedAt.toISOString() });

  // זיהוי משתמש מחובר הוא תוספת בלבד: כשל בו לא מונע מסירת בקשת ביטול
  const session = await Promise.resolve()
    .then(() => auth())
    .catch(() => null);
  try {
    const { messageId } = await sendCancellationRequest({
      ...data,
      email: data.email || undefined,
      reason: data.reason || undefined,
      reference,
      receivedAt,
      account: session?.user?.id ? { userId: session.user.id, email: session.user.email } : undefined,
    });
    // לאיתור הפנייה: מספר הפנייה מופיע בנושא המייל ובשורה הזו ביומן השרת (בלי פרטים אישיים)
    console.info(`[cancel-request] sent ${reference} at ${receivedAt.toISOString()} message ${messageId ?? "(no id)"}`);
  } catch (error) {
    console.error("[cancel-request] failed to send:", error);
    return NextResponse.json(
      { error: "לא ניתן היה לשלוח את הבקשה כרגע. ניתן למסור את הודעת הביטול בטלפון, בוואטסאפ או בדוא\"ל (ראו בהמשך העמוד)." },
      { status: 503 }
    );
  }
  return NextResponse.json({ reference, receivedAt: receivedAt.toISOString() });
}
