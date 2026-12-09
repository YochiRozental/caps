import { NextResponse } from "next/server";
import { requireActiveUser } from "@/lib/require-user";
import { prisma } from "@/lib/prisma";
import { finalizePayment } from "@/lib/payments/booking-payment";
import { errorResponse, getFlowProvider, notFound } from "@/lib/payments/flow";
import { VERIFY_UNAVAILABLE_CODE, VERIFY_UNAVAILABLE_MESSAGE, isTransientVerifyFailure, verifyFailureLogLine } from "@/lib/payments/verify-errors";

/**
 * מצב תשלום. כל קריאה מאמתת מול הספק בצד השרת (והיא זו שמאשרת את ההזמנה אם התשלום הצליח),
 * ולכן "דף החזרה" של הדפדפן לא קובע דבר. נגיש לבעל התשלום ולמנהל בלבד.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const provider = getFlowProvider();
  if (!provider) return notFound();
  const authed = await requireActiveUser();
  if ("response" in authed) return authed.response;

  const { id } = await params;
  const payment = await prisma.payment.findUnique({ where: { id }, select: { userId: true } });
  const isAdmin = authed.user.role === "ADMIN";
  if (!payment || (!isAdmin && payment.userId !== authed.user.id)) return notFound();

  try {
    const result = await finalizePayment({ paymentId: id, provider });
    const current = await prisma.payment.findUniqueOrThrow({
      where: { id },
      select: {
        status: true,
        purpose: true,
        amountAgorot: true,
        appointment: { select: { id: true, status: true, paymentStatus: true } },
        hoursPackage: { select: { id: true, hours: true, minutesRemaining: true, expiresAt: true } },
        shiftPurchase: { select: { id: true, status: true, startDate: true, endDate: true } },
      },
    });
    return NextResponse.json({
      outcome: result.outcome,
      paymentStatus: current.status,
      amountAgorot: current.amountAgorot,
      purpose: current.purpose,
      appointment: current.appointment,
      package: current.hoursPackage,
      shift: current.shiftPurchase,
    });
  } catch (err) {
    // תקלה זמנית מול Make/Grow: התשלום נשאר ממתין (לא מאושר ולא נדחה), והלקוח מקבל הסבר ברור במקום שגיאה כללית
    if (isTransientVerifyFailure(err)) {
      console.error(verifyFailureLogLine(err, id));
      return NextResponse.json({ error: VERIFY_UNAVAILABLE_MESSAGE, code: VERIFY_UNAVAILABLE_CODE }, { status: 503 });
    }
    return errorResponse(err, { paymentAttempt: true });
  }
}
