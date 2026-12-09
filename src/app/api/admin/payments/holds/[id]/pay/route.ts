import { NextResponse } from "next/server";
import { startBookingPayment } from "@/lib/payments/booking-payment";
import { AdminPricingError, parseAdminPricing } from "@/lib/payments/admin-pricing";
import { errorResponse, getFlowProvider, notFound, requireAdminAppointment, withoutProviderInternals } from "@/lib/payments/flow";

/**
 * מנהל פותח תשלום להחזקה שיצר, עבור הלקוח שנבחר. הסכום והחלק מהיתרה מחושבים בשרת, כמו אצל לקוח.
 * תמחור מנהל להזמנה הזו בלבד (pricing: מחיר ידני או הנחה באחוזים) מתקבל כהוראה ולא כסכום מחויב: השרת מחשב את המחיר הסופי
 * מהמחיר הרגיל, מאמת אותו מול הסכום שהמנהל ראה (expectedFinalAgorot), ורושם את המנהל, המחיר המקורי, ההנחה והמחיר הסופי.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const provider = getFlowProvider();
  if (!provider) return notFound();
  const { id } = await params;
  const authed = await requireAdminAppointment(id);
  if ("response" in authed) return authed.response;

  const body = await request.json().catch(() => null);
  try {
    let input;
    try {
      input = parseAdminPricing(body?.pricing);
    } catch (err) {
      if (err instanceof AdminPricingError) return NextResponse.json({ error: err.message, code: "INVALID" }, { status: 400 });
      throw err;
    }
    const expected = body?.pricing?.expectedFinalAgorot;
    if (expected !== undefined && !Number.isInteger(expected)) {
      return NextResponse.json({ error: "הסכום שהוצג אינו תקין", code: "INVALID" }, { status: 400 });
    }
    const started = await startBookingPayment({
      appointmentId: id,
      userId: authed.userId,
      provider,
      useBalance: body?.useBalance !== false,
      adminPricing: { adminId: authed.adminId, input, expectedFinalAgorot: expected },
    });
    return NextResponse.json(withoutProviderInternals(started));
  } catch (err) {
    return errorResponse(err, { paymentAttempt: true });
  }
}
