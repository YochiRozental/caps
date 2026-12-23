import { NextResponse } from "next/server";
import { settleHoldByAdmin } from "@/lib/payments/booking-payment";
import { AdminPricingError, parseAdminPricing } from "@/lib/payments/admin-pricing";
import { errorResponse, getFlowProvider, notFound, requireAdminAppointment } from "@/lib/payments/flow";
import { isFinanceAdminEnabled } from "@/lib/finance/flag";
import { FinanceError } from "@/lib/finance/errors";
import { financeErrorResponse, mutationGuard } from "@/lib/finance/http";

/** מנהל משלים החזקה שיצר במזומן, בהעברה בנקאית או בתשלום דחוי. המחיר מחושב בשרת ומאומת מול מה שהוצג */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const provider = getFlowProvider();
  if (!provider || !isFinanceAdminEnabled()) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const { id } = await params;
  const authed = await requireAdminAppointment(id);
  if ("response" in authed) return authed.response;

  const body = await request.json().catch(() => null);
  try {
    let pricing;
    try {
      pricing = parseAdminPricing(body?.pricing);
    } catch (err) {
      if (err instanceof AdminPricingError) return NextResponse.json({ error: err.message, code: "INVALID" }, { status: 400 });
      throw err;
    }
    return NextResponse.json(
      await settleHoldByAdmin({ appointmentId: id, adminId: authed.adminId, provider, pricing, method: body?.method, expectedFinalAgorot: body?.expectedFinalAgorot, paidOn: body?.paidOn, reference: body?.reference, confirmReceived: body?.confirmReceived })
    );
  } catch (err) {
    return err instanceof FinanceError ? financeErrorResponse(err) : errorResponse(err);
  }
}
