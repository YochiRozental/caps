import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/require-admin";
import { normalizeIdNumber } from "@/lib/profile";
import { unverifiedNewUserWhere } from "@/lib/unverified-signup";

/**
 * איתור חשבון לפי מספר זהות מלא, למנהל בלבד, כולל הרשמות שלא הושלמו (שאינן ברשימת המשתמשים).
 * POST כדי שמספר הזהות לא יופיע בכתובת ובלוגים. התאמה מדויקת בלבד, וקריאה בלבד.
 */
export async function POST(request: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const body = await request.json().catch(() => null);
  const raw = typeof body?.idNumber === "string" ? body.idNumber.trim() : "";
  if (!/^\d{5,9}$/.test(raw)) return NextResponse.json({ error: "יש להקליד מספר זהות, ספרות בלבד" }, { status: 400 });
  const idNumber = normalizeIdNumber(raw);
  const found = await prisma.user.findFirst({ where: { idNumber }, select: { id: true, name: true, phone: true, status: true } });
  const incomplete = !!found && !!(await prisma.user.findFirst({ where: { AND: [{ id: found.id }, unverifiedNewUserWhere] }, select: { id: true } }));
  return NextResponse.json({ user: found ? { ...found, incomplete } : null }, { headers: { "Cache-Control": "private, no-store" } });
}
