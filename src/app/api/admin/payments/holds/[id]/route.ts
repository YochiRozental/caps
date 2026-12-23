import { isFinanceAdminEnabled } from "@/lib/finance/flag";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { errorResponse, getFlowProvider, notFound, requireAdminAppointment } from "@/lib/payments/flow";
import { isAdminBookingCardPaymentAvailable } from "@/lib/payments/online-scope";
import { getHoldDetails } from "@/lib/payments/views";

/**
 * מצב החזקה/הזמנה שנוצרה על ידי מנהל: אותם נתונים שדף הצ'קאאוט של לקוח מקבל, עבור הלקוח שנבחר.
 * cardPaymentAvailable: האם תשלום באשראי על הזמנה מותר בסביבה הזו (דגל נפרד ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED, ספק אמיתי בלבד).
 * הדגל נאכף בשרת בכל מקרה; כאן הוא רק מאפשר לממשק להסביר למנהל מראש למה האפשרות חסומה
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const provider = getFlowProvider();
  if (!provider) return notFound();
  const { id } = await params;
  const authed = await requireAdminAppointment(id);
  if ("response" in authed) return authed.response;

  try {
    const details = await getHoldDetails(id, authed.userId);
    const customer = await prisma.user.findUnique({ where: { id: authed.userId }, select: { name: true } });
    return NextResponse.json({ ...details, customerName: customer?.name, cardPaymentAvailable: isAdminBookingCardPaymentAvailable(provider), manualPaymentAvailable: isFinanceAdminEnabled() });
  } catch (err) {
    return errorResponse(err);
  }
}
