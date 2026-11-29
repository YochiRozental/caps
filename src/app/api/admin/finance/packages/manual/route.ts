import { NextResponse } from "next/server";
import { adminRoute, readJson, str } from "@/lib/finance/http";
import { activateManualPurchase } from "@/lib/finance/package-admin";
import { environmentOf } from "@/lib/payments/shared";

/** הפעלת כרטיסייה אחרי תשלום במזומן/העברה בנקאית (אישור מפורש שהתשלום התקבל). ללא עסקת Grow */
export async function POST(request: Request) {
  return adminRoute(request, { write: true }, async ({ admin, provider }) => {
    const body = await readJson(request);
    const res = await activateManualPurchase({
      userId: str(body.userId) ?? "",
      adminId: admin.id,
      hours: body.hours,
      workshop: body.workshop,
      amountAgorot: body.amountAgorot,
      method: body.method,
      paidOn: body.paidOn,
      reference: body.reference,
      confirmReceived: body.confirmReceived,
      clientKey: body.clientKey,
      environment: environmentOf(provider),
    });
    return NextResponse.json(res);
  });
}
