import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { clientIp } from "@/lib/client-ip";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { allowVerifyAttempt, normalizeEmail, verifyCode } from "@/lib/email-verification";
import { notifyNewUserPending } from "@/lib/new-user-alert";
import { getMissingBookingDetails, splitMissingForClient } from "@/lib/profile";

const schema = z.object({ email: z.string().trim().email().max(120), code: z.string().trim().regex(/^\d{6}$/) });

const INVALID = "הקוד שגוי או שפג תוקפו. ניתן לבקש קוד חדש.";

/**
 * אימות קוד. תשובת כשל אחת בלבד, בלי קשר לסיבה (כתובת לא רשומה, קוד שגוי, פג תוקף, ניסיונות מוצו).
 * הניסיונות מוגבלים לכל קוד (5), לכל כתובת ולכל IP בחלון שעה (במסד), כך שבקשת קוד חדש אינה מאפסת את ההגנה.
 */
export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: INVALID }, { status: 400 });

  const email = normalizeEmail(parsed.data.email);
  const ip = clientIp(request.headers);
  if (!(await allowVerifyAttempt(prisma, email, ip))) {
    return NextResponse.json({ error: "בוצעו ניסיונות רבים מדי. נא לנסות שוב מאוחר יותר." }, { status: 429 });
  }

  const result = await verifyCode(prisma, { email, code: parsed.data.code });
  if (!result.ok) return NextResponse.json({ error: INVALID }, { status: 400 });

  // התראה למנהל רק אחרי אימות המייל. אינה זורקת; חד-פעמית (כפילות נחסמת בתשתית ההתראה). למשתמש Google שטרם השלים פרטים תישלח בהשלמתם
  try {
    const user = await prisma.user.findUnique({
      where: { id: result.userId },
      select: { role: true, status: true, firstName: true, lastName: true, phone: true, idNumber: true, gender: true, adultDeclaredAt: true },
    });
    if (user && user.role === "CLIENT" && user.status === "PENDING" && splitMissingForClient(getMissingBookingDetails(user)).clientMissing.length === 0) {
      await notifyNewUserPending({ userId: result.userId, requestUrl: request.url });
    }
  } catch (error) {
    console.error("[email-verification] admin alert failed:", error instanceof Error ? error.name : "unknown");
  }
  return NextResponse.json({ ok: true });
}
