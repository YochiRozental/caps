import { NextResponse } from "next/server";
import { withoutProviderInternals } from "@/lib/payments/flow";
import { quoteShiftRenewal, startShiftRenewal } from "@/lib/shifts/purchase";
import { requireShownAmount } from "@/lib/payments/shown-amount";
import { mutationGuard, notFound, purchaseErrorResponse, purchaseGateProvider, readJson, requireClient, str } from "@/lib/shifts/http";

/** מחיר החידוש, להצגה לפני האישור */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!purchaseGateProvider()) return notFound();
  const authed = await requireClient();
  if (authed.response) return authed.response;
  try {
    const quote = await quoteShiftRenewal({ userId: authed.user.id, shiftId: (await params).id });
    return NextResponse.json({ totalAgorot: quote.totalAgorot, startDate: quote.startDate });
  } catch (err) {
    return purchaseErrorResponse(err, { paymentAttempt: false });
  }
}

/** חידוש עצמאי של משמרת לתקופה נוספת של 12 מפגשים, באישור מפורש (confirm), במחיר הנוכחי של המשמרת. אין חידוש אוטומטי */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const provider = purchaseGateProvider();
  if (!provider) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const authed = await requireClient();
  if (authed.response) return authed.response;
  const body = await readJson(request);
  try {
    const started = await startShiftRenewal({ userId: authed.user.id, shiftId: (await params).id, confirm: body?.confirm, clientKey: str(body?.clientKey) ?? "", provider, expectedAmountAgorot: requireShownAmount(body?.expectedAmountAgorot) });
    return NextResponse.json(withoutProviderInternals(started), { status: 201 });
  } catch (err) {
    return purchaseErrorResponse(err);
  }
}
