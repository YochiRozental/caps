import { NextResponse } from "next/server";
import { messageBody } from "@/lib/booking-messages";
import { getRegularPricing, hourlyAgorotFor } from "@/lib/payments/pricing-db";
import { ROOM_KEYS } from "@/lib/rooms";

export const dynamic = "force-dynamic";

/**
 * מחיר מחירון לשעה בכל קליניקה (אגורות), לתצוגה במסך ההזמנה. ציבורי, כמו עמוד המחירון. הנחות וניצול כרטיסייה
 * מחושבים בשרת בשלב התשלום; הסכום לחיוב לעולם אינו נלקח מהדפדפן.
 */
export async function GET() {
  try {
    const pricing = await getRegularPricing();
    return NextResponse.json({ hourlyAgorot: Object.fromEntries(ROOM_KEYS.map((key) => [key, hourlyAgorotFor(pricing, key)])) });
  } catch {
    return NextResponse.json(messageBody("PRICING_UNAVAILABLE"), { status: 503 });
  }
}
