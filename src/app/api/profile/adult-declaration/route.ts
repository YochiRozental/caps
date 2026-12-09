import { NextResponse } from "next/server";
import { messageBody } from "@/lib/booking-messages";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { ADULT_DECLARATION_ERROR } from "@/lib/profile";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";

/**
 * הצהרת 18+ קצרה למשתמש ותיק שטרם הצהיר, לפני הזמנה או רכישה חדשה. אינה דורשת פרטים נוספים ואינה שומרת תאריך לידה.
 * אטומית: מועד ההצהרה המקורי לעולם לא נדרס (תנאי adultDeclaredAt = null בעדכון עצמו).
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request) || !isJsonRequest(request)) return NextResponse.json({ error: "בקשה לא מורשית" }, { status: 403 });
  const session = await auth();
  if (!session?.user) return NextResponse.json(messageBody("AUTH_REQUIRED"), { status: 401 });
  const body = await request.json().catch(() => null);
  if (body?.adultDeclaration !== true) return NextResponse.json({ error: ADULT_DECLARATION_ERROR }, { status: 400 });
  await prisma.user.updateMany({
    where: { id: session.user.id, role: "CLIENT", adultDeclaredAt: null },
    data: { adultDeclaredAt: new Date(), adultDeclarationSource: "PRE_ACTION" },
  });
  return NextResponse.json({ ok: true });
}
