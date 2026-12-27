import { NextResponse } from "next/server";
import { getMyShifts } from "@/lib/shifts/views";
import { gateProvider, notFound, requireClient, shiftErrorResponse } from "@/lib/shifts/http";
import { isOnlineShiftPurchaseAvailable } from "@/lib/payments/online-scope";
import { SESSIONS_TOTAL } from "@/lib/shifts/sessions-model";

/**
 * המשמרות שלי: רשימה וזכאות. הנתיב קיים רק כשהשער פתוח (404 אחרת) ומחזיר נתוני המשתמש עצמו בלבד.
 * רכישה עצמאית (POST /api/shifts/purchase) זמינה רק עם ONLINE_SHIFT_PAYMENT_ENABLED; בלעדיו משמרת נקבעת ע"י ההנהלה ומשולמת בתשלום ידני.
 * onlinePurchase מאפשר לממשק להציג או להסתיר את הרכישה (הנתיבים עצמם נאכפים בשרת).
 */
export async function GET() {
  const provider = gateProvider();
  if (!provider) return notFound();
  const authed = await requireClient();
  if (authed.response) return authed.response;
  try {
    const view = await getMyShifts({ userId: authed.user.id });
    return NextResponse.json({ ...view, onlinePurchase: { available: isOnlineShiftPurchaseAvailable(provider), sessions: SESSIONS_TOTAL } });
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
