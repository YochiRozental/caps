import { NextResponse } from "next/server";
import { withoutProviderInternals } from "@/lib/payments/flow";
import { getOpenShiftPurchase, startShiftPurchase } from "@/lib/shifts/purchase";
import { requireShownAmount } from "@/lib/payments/shown-amount";
import { mutationGuard, notFound, purchaseErrorResponse, purchaseGateProvider, readJson, requireClient, str } from "@/lib/shifts/http";
import type { RoomKey } from "@/generated/prisma/client";

/**
 * רכישה עצמאית של משמרת (12 מפגשים) בעסקה אחת מול Grow, עם פריסה לעד 3 תשלומים. קיימת רק כשהשער פתוח וגם
 * ONLINE_SHIFT_PAYMENT_ENABLED (404 אחרת). נקלטים רק חדר, משמרת, תאריך התחלה ומפתח אידמפוטנטיות: המחיר נקבע בשרת.
 */
export async function GET() {
  const provider = purchaseGateProvider();
  if (!provider) return notFound();
  const authed = await requireClient();
  if (authed.response) return authed.response;
  try {
    return NextResponse.json({ open: await getOpenShiftPurchase(authed.user.id, provider) });
  } catch (err) {
    return purchaseErrorResponse(err, { paymentAttempt: false });
  }
}

export async function POST(request: Request) {
  const provider = purchaseGateProvider();
  if (!provider) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const authed = await requireClient();
  if (authed.response) return authed.response;
  const body = await readJson(request);
  try {
    const started = await startShiftPurchase({
      userId: authed.user.id,
      roomKey: (str(body?.roomKey) ?? "") as RoomKey,
      windowId: str(body?.windowId) ?? "",
      startDate: str(body?.startDate) ?? "",
      clientKey: str(body?.clientKey) ?? "",
      provider,
      expectedAmountAgorot: requireShownAmount(body?.expectedAmountAgorot),
    });
    return NextResponse.json(withoutProviderInternals(started), { status: 201 });
  } catch (err) {
    return purchaseErrorResponse(err);
  }
}
