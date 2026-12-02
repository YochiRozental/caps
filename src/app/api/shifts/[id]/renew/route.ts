import { NextResponse } from "next/server";
import { withoutProviderInternals } from "@/lib/payments/flow";
import { startShiftRenewal } from "@/lib/shifts/purchase";
import { mutationGuard, notFound, purchaseErrorResponse, purchaseGateProvider, readJson, requireClient, str } from "@/lib/shifts/http";

/** חידוש עצמאי של ססיה לתקופה נוספת של 12 מפגשים, באישור מפורש (confirm), במחיר הנוכחי של המשבצת. אין חידוש אוטומטי */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const provider = purchaseGateProvider();
  if (!provider) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const authed = await requireClient();
  if (authed.response) return authed.response;
  const body = await readJson(request);
  try {
    const started = await startShiftRenewal({ userId: authed.user.id, shiftId: (await params).id, confirm: body?.confirm, clientKey: str(body?.clientKey) ?? "", provider });
    return NextResponse.json(withoutProviderInternals(started), { status: 201 });
  } catch (err) {
    return purchaseErrorResponse(err);
  }
}
