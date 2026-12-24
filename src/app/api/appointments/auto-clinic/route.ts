import { NextResponse } from "next/server";
import { BookingError } from "@/lib/booking-error";
import { findAutoClinic } from "@/lib/auto-clinic";
import { requireBookingUser } from "@/lib/payments/flow";
import { isWebDuration } from "@/lib/slots";
import { bookingErrorBody, messageBody } from "@/lib/booking-messages";

/**
 * בחירת קליניקה פנויה אוטומטית. קריאה בלבד: לא יוצרת הזמנה, לא שומרת שעות ולא מחייבת.
 * הזמינות מאומתת שוב, תחת נעילה, בעת ההזמנה עצמה (createAppointment / createBookingHold).
 */
export async function POST(request: Request) {
  const authed = await requireBookingUser();
  if ("response" in authed) return authed.response;

  const body = await request.json().catch(() => null);
  const start = new Date(body?.startTime);
  const end = new Date(body?.endTime);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return NextResponse.json(messageBody("INVALID_DATETIME"), { status: 400 });
  }
  if (!isWebDuration((end.getTime() - start.getTime()) / 60000)) {
    return NextResponse.json(messageBody("DURATION_WHOLE_HOURS"), { status: 400 });
  }

  try {
    const roomKey = await findAutoClinic({ userId: authed.user.id, startTime: start, endTime: end });
    if (!roomKey) {
      return NextResponse.json(messageBody("NO_CLINIC_AVAILABLE"), { status: 404 });
    }
    return NextResponse.json({ roomKey });
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json(bookingErrorBody(err), { status: 409 });
    }
    console.error(err);
    return NextResponse.json(messageBody("GENERIC_ERROR"), { status: 500 });
  }
}
