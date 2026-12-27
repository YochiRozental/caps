import { NextResponse } from "next/server";
import { getRealProviderConfigProblem } from "@/lib/payments/config";
import { isStagingGateActive } from "@/lib/staging-gate/config";
import { messageBody } from "@/lib/booking-messages";

/**
 * ספק אמיתי (make/grow) מוגדר אך התצורה שגויה: מחזירים 503 במקום 404/דילוג על התשלום. ההודעה המפורטת (שמות משתנים
 * בלבד) נרשמת בלוג השרת, ומוצגת בתשובה רק כששער ה-Staging פעיל (לא ב-Production).
 */
export function paymentUnavailableProblem(): string | null {
  const problem = getRealProviderConfigProblem();
  if (problem) console.error("[payments] provider misconfigured:", problem);
  return problem;
}

/** context: ההקשר שבו המשתמש נתקל בכשל (הזמנה, רכישת כרטיסייה או רכישת משמרת), לניסוח מתאים */
export function paymentUnavailableResponse(problem: string, context: "booking" | "package" | "session" = "booking") {
  return NextResponse.json(
    {
      ...messageBody("PAYMENT_UNAVAILABLE", { context }),
      ...(isStagingGateActive("") ? { detail: problem } : {}),
    },
    { status: 503 },
  );
}
