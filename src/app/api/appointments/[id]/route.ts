import { NextResponse } from "next/server";
import { requireActiveUser } from "@/lib/require-user";
import { cancelAppointment, BookingError } from "@/lib/booking";

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const authed = await requireActiveUser();
  if ("response" in authed) return authed.response;

  const { id } = await params;

  try {
    const appointment = await cancelAppointment(id, authed.user);
    return NextResponse.json(appointment);
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: 403 });
    }
    console.error(err);
    return NextResponse.json({ error: "שגיאה בביטול ההזמנה" }, { status: 500 });
  }
}
