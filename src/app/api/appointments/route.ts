import { NextResponse } from "next/server";
import { EMAIL_NOT_VERIFIED_BODY } from "@/lib/email-verification-policy";
import { isPaymentFlowRequiredFor } from "@/lib/payments/flow";
import { paymentUnavailableProblem, paymentUnavailableResponse } from "@/lib/payments/unavailable";
import { auth } from "@/auth";
import { createAppointment, BookingError } from "@/lib/booking";
import type { RoomKey } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { bookingBlockBody } from "@/lib/profile";
import { WEB_BOOKING_DURATION_MINUTES } from "@/lib/slots";

export async function GET() {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json({ error: "יש להתחבר" }, { status: 401 });
  }

  const appointments = await prisma.appointment.findMany({
    where: { userId: session.user.id, status: { not: "PENDING_PAYMENT" } },
    include: { room: true },
    orderBy: { startTime: "desc" },
  });

  return NextResponse.json(appointments);
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user) {
    return NextResponse.json(
      { error: "יש להתחבר כדי להזמין קליניקה", code: "AUTH_REQUIRED" },
      { status: 401 },
    );
  }

  // פרטי החובה נבדקים מול מסד הנתונים (לא מול ה-session), כדי שלא ניתן לעקוף את הבדיקה
  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!user) {
    return NextResponse.json(
      { error: "יש להתחבר כדי להזמין קליניקה", code: "AUTH_REQUIRED" },
      { status: 401 },
    );
  }
  // ספק אמיתי מוגדר אך שבור: חוסמים (כשל סגור) במקום לאשר הזמנה בלי תשלום
  const unavailable = paymentUnavailableProblem();
  if (unavailable) return paymentUnavailableResponse(unavailable);
  // כשזרימת התשלום פעילה, הזמנה ישירה בלי החזקה ותשלום חסומה (אחרת אפשר לעקוף את התשלום בקריאת API ישירה)
  if (isPaymentFlowRequiredFor()) {
    return NextResponse.json(
      { error: "ההזמנה מתבצעת דרך מסך התשלום", code: "PAYMENT_REQUIRED" },
      { status: 409 },
    );
  }
  if (session.user.emailConfirmed === false) return NextResponse.json(EMAIL_NOT_VERIFIED_BODY, { status: 403 });
  const block = bookingBlockBody(user);
  if (block) return NextResponse.json(block, { status: 422 });
  if (user.status !== "APPROVED") {
    return NextResponse.json(
      { error: "החשבון שלך טרם אושר להזמנת קליניקה", code: "NOT_APPROVED" },
      { status: 403 },
    );
  }

  const body = await request.json().catch(() => null);
  const roomKey = body?.roomKey as RoomKey | undefined;
  const startTime = body?.startTime as string | undefined;
  const endTime = body?.endTime as string | undefined;
  const notes = body?.notes as string | undefined;

  if (!roomKey || !startTime || !endTime) {
    return NextResponse.json(
      { error: "חסרים פרטים להזמנת קליניקה" },
      { status: 400 },
    );
  }

  const durationMinutes =
    (new Date(endTime).getTime() - new Date(startTime).getTime()) / 60000;
  if (durationMinutes !== WEB_BOOKING_DURATION_MINUTES) {
    return NextResponse.json(
      { error: "ניתן להזמין חדר לשעה אחת בלבד" },
      { status: 400 },
    );
  }

  try {
    const appointment = await createAppointment({
      userId: user.id,
      roomKey,
      startTime: new Date(startTime),
      endTime: new Date(endTime),
      notes,
      source: "WEB",
    });
    return NextResponse.json(appointment, { status: 201 });
  } catch (err) {
    if (err instanceof BookingError) {
      return NextResponse.json({ error: err.message }, { status: 409 });
    }
    console.error(err);
    return NextResponse.json(
      { error: "שגיאה בהזמנת הקליניקה" },
      { status: 500 },
    );
  }
}
