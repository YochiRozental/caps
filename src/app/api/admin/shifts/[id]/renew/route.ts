import { NextResponse } from "next/server";
import { withoutProviderInternals } from "@/lib/payments/flow";
import { startShiftRenewal } from "@/lib/shifts/purchase";
import { adminPurchaseErrorResponse, adminPurchaseProvider } from "@/lib/shifts/admin-purchase-http";
import { mutationGuard, readJson, requireAdminUser, str } from "@/lib/shifts/http";

/** חידוש משמרת של לקוח לתקופה נוספת של 12 מפגשים: באישור מפורש, במחיר הנוכחי, בעסקה אחת ב-Grow. אין חידוש אוטומטי */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const gate = adminPurchaseProvider();
  if (gate.response) return gate.response;
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  try {
    const started = await startShiftRenewal({ adminId: admin.user.id, shiftId: (await params).id, confirm: body?.confirm, clientKey: str(body?.clientKey) ?? "", provider: gate.provider });
    return NextResponse.json(withoutProviderInternals(started), { status: 201 });
  } catch (err) {
    return adminPurchaseErrorResponse(err);
  }
}
