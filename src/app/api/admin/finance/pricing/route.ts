import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { adminRoute, readJson } from "@/lib/finance/http";
import { FinanceError } from "@/lib/finance/errors";
import type { RoomPriceInput } from "@/lib/payments/room-prices";
import { getRegularPricing, listRoomPrices, saveRegularPricing, validateRegularPricingInput, type RegularPricingDef } from "@/lib/payments/pricing-db";

async function withUpdatedByName(pricing: RegularPricingDef) {
  const updatedByName = pricing.updatedById
    ? (await prisma.user.findUnique({ where: { id: pricing.updatedById }, select: { name: true } }))?.name ?? null
    : null;
  return { ...pricing, updatedByName };
}

/** undefined = המחירים הפרטניים לא נשלחו ונשארים כמו שהם */
function parseRooms(value: unknown): RoomPriceInput[] | undefined {
  if (value === undefined) return undefined;
  const ok =
    Array.isArray(value) &&
    value.length <= 100 &&
    value.every((r) => r && typeof r === "object" && typeof r.roomKey === "string" && typeof r.hourlyAgorot === "number" && typeof r.active === "boolean" && (r.id === undefined || typeof r.id === "string"));
  if (!ok) throw new FinanceError("נתונים לא תקינים", "INVALID");
  return (value as RoomPriceInput[]).map((r) => ({ id: r.id, roomKey: r.roomKey, hourlyAgorot: r.hourlyAgorot, active: r.active }));
}

/** מחיר שעה בודדת (לתצוגת הממשק). כרטיסיות: /api/admin/packages/catalog. מחירי המשמרות החודשיות מנוהלים ב-/api/admin/shifts/windows */
export async function GET(request: Request) {
  return adminRoute(request, { write: false }, async () => {
    const pricing = await withUpdatedByName(await getRegularPricing());
    return NextResponse.json({ pricing, rooms: await listRoomPrices() });
  });
}

/** שמירת התמחור הרגיל. חל מיידית על רכישות/הזמנות חדשות; תשלומים וחבילות קיימים אינם מושפעים */
export async function PUT(request: Request) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    const input = validateRegularPricingInput(body);
    const pricing = await withUpdatedByName(await saveRegularPricing({ adminId: admin.id, input, rooms: parseRooms(body.rooms) }));
    return NextResponse.json({ pricing, rooms: await listRoomPrices() });
  });
}
