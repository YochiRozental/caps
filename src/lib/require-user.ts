import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";

/**
 * משתמש מחובר שאינו חסום. התפקיד והסטטוס נקראים מהמסד בכל קריאה, לא מה-JWT, כך ש-Session ישן של משתמש שנחסם או שהורד מתפקידו
 * אינו מאפשר פעולות. בכוונה אינו דורש אישור מנהל: זה נאכף בנתיבים שזקוקים לו (requireBookingUser וכו').
 */
export async function requireActiveUser(): Promise<
  { user: { id: string; role: "CLIENT" | "ADMIN" } } | { response: NextResponse }
> {
  const session = await auth();
  if (!session?.user?.id) return { response: NextResponse.json({ error: "יש להתחבר" }, { status: 401 }) };
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, role: true, status: true } });
  if (!user) return { response: NextResponse.json({ error: "יש להתחבר" }, { status: 401 }) };
  if (user.status === "BLOCKED") return { response: NextResponse.json({ error: "החשבון חסום" }, { status: 403 }) };
  return { user: { id: user.id, role: user.role } };
}
