import { NextResponse } from "next/server";
import { BookingError } from "@/lib/booking-error";
import { findAutoClinic } from "@/lib/auto-clinic";
import { requireBookingUser } from "@/lib/payments/flow";
import { WEB_BOOKING_DURATION_MINUTES } from "@/lib/slots";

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
    return NextResponse.json({ error: "יש לבחור תאריך וטווח שעות תקין" }, { status: 400 });
  }
  if ((end.getTime() - start.getTime()) / 60000 !== WEB_BOOKING_DURATION_MINUTES) {
    return NextResponse.json({ error: "ניתן להזמין קליניקה לשעה אחת בלבד" }, { status: 400 });
  }

  try {
    const roomKey = await findAutoClinic({ userId: authed.user.id, startTime: start, endTime: end });
    if (!roomKey) {
      return NextResponse.json(
        { error: "אין קליניקה פנויה בתאריך ובשעות שנבחרו. נסו שעה אחרת", code: "NO_CLINIC_AVAILABLE" },
        { status: 404 },
      );
    }
    return NextResponse.json({ roomKey });
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error(err);
    return NextResponse.json({ error: "שגיאה בחיפוש קליניקה פנויה" }, { status: 500 });
  }
}
