import { NextResponse } from "next/server";
import { messageBody } from "@/lib/booking-messages";
import { auth } from "@/auth";
import { getOpenPackagePurchase } from "@/lib/payments/packages";
import { errorResponse, getFlowProvider, notFound } from "@/lib/payments/flow";

/**
 * רכישת הכרטיסייה הפתוחה של המשתמש המחובר (אם יש), לפי השרת: מוצגת בכל מכשיר, דפדפן ולשונית. כולל את קישור
 * התשלום הקיים כשהוא ידוע בלי פנייה ל-Make. אין כאן אימות מול הספק ואין יצירת קישור.
 */
export async function GET() {
  const provider = getFlowProvider();
  if (!provider) return notFound();
  const session = await auth();
  if (!session?.user) return NextResponse.json(messageBody("AUTH_REQUIRED"), { status: 401 });
  try {
    const open = await getOpenPackagePurchase(session.user.id, provider);
    return NextResponse.json({ open }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return errorResponse(err);
  }
}
