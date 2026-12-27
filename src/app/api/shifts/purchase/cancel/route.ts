import { NextResponse } from "next/server";
import { cancelShiftPurchase } from "@/lib/shifts/purchase";
import { mutationGuard, notFound, purchaseErrorResponse, purchaseGateProvider, readJson, requireClient, str } from "@/lib/shifts/http";

/** ביטול רכישת משמרת ממתינה (משחרר את המפגשים). מותר רק אחרי שהספק אישר שהתשלום לא בוצע */
export async function POST(request: Request) {
  const provider = purchaseGateProvider();
  if (!provider) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const authed = await requireClient();
  if (authed.response) return authed.response;
  const body = await readJson(request);
  try {
    return NextResponse.json(await cancelShiftPurchase({ userId: authed.user.id, shiftId: str(body?.shiftId) ?? "", provider }));
  } catch (err) {
    return purchaseErrorResponse(err);
  }
}
