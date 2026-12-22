import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

/**
 * הקליניקות שהושבתו על ידי ההנהלה, לתצוגה במסך ההזמנה. ציבורי כמו תפוסת החדרים, ומחזיר מפתחות בלבד.
 * האכיפה עצמה נשארת בשרת בעת ההזמנה.
 */
export async function GET() {
  const rooms = await prisma.room.findMany({ where: { active: false }, select: { key: true } });
  return NextResponse.json({ inactive: rooms.map((r) => r.key) }, { headers: { "Cache-Control": "no-store" } });
}
