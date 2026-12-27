import { NextResponse } from "next/server";
import { PaymentFlowError } from "@/lib/payments/shared";
import { gateProvider, purchaseErrorResponse } from "@/lib/shifts/http";
import { isOnlineShiftPurchaseAvailable } from "@/lib/payments/online-scope";
import type { PaymentProvider } from "@/lib/payments/provider";

/** עזרים לנתיבי המנהל שפותחים ומנהלים עסקת משמרת ב-Grow עבור לקוח */

type ProviderOrResponse = { provider: PaymentProvider; response?: undefined } | { provider?: undefined; response: NextResponse };

/** אותו שער ואותו דגל כמו רכישת משמרת של לקוח. כשהתשלום סגור המנהל מקבל הסבר ולא 404 */
export function adminPurchaseProvider(): ProviderOrResponse {
  const provider = gateProvider();
  if (!provider) return { response: NextResponse.json({ error: "לא נמצא" }, { status: 404 }) };
  if (!isOnlineShiftPurchaseAvailable(provider)) {
    return { response: NextResponse.json({ error: "תשלום משמרת ב-Grow אינו פעיל בסביבה זו, ולכן לא ניתן ליצור או לחדש משמרת" }, { status: 400 }) };
  }
  return { provider };
}

/** הודעות הרכישה מנוסחות ללקוח; כאן הן מנוסחות למנהל */
export function adminPurchaseErrorResponse(err: unknown) {
  if (err instanceof PaymentFlowError && err.code === "PURCHASE_OPEN") {
    return NextResponse.json({ error: "ללקוח כבר יש משמרת שממתינה לתשלום. יש להשלים או לבטל אותה לפני יצירת משמרת נוספת", code: err.code }, { status: 409 });
  }
  if (err instanceof PaymentFlowError && err.reason === "ADULT_DECLARATION_REQUIRED") {
    return NextResponse.json({ error: "הלקוח טרם אישר הצהרת בגירות בחשבונו, ולכן לא ניתן לפתוח עבורו עסקה", code: err.code }, { status: 403 });
  }
  return purchaseErrorResponse(err);
}
