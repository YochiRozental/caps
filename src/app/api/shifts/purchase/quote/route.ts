import { NextResponse } from "next/server";
import { quoteShiftPurchase } from "@/lib/shifts/purchase";
import { mutationGuard, notFound, purchaseErrorResponse, purchaseGateProvider, readJson, requireClient, str } from "@/lib/shifts/http";
import type { RoomKey } from "@/generated/prisma/client";

/** הצעת מחיר לרכישת משמרת: מחיר כולל, 12 המפגשים ועד 3 תשלומים. קריאה בלבד (בלי נעילה ובלי כתיבה) */
export async function POST(request: Request) {
  if (!purchaseGateProvider()) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const authed = await requireClient();
  if (authed.response) return authed.response;
  const body = await readJson(request);
  try {
    return NextResponse.json(
      await quoteShiftPurchase({ userId: authed.user.id, roomKey: (str(body?.roomKey) ?? "") as RoomKey, windowId: str(body?.windowId) ?? "", startDate: str(body?.startDate) ?? "" })
    );
  } catch (err) {
    return purchaseErrorResponse(err, { paymentAttempt: false });
  }
}
