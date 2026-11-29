import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { recordOverrun } from "@/lib/finance/booking-charges";

/** תיעוד חריגה בדקות; חיוב יחסי רק באישור מפורש ובסכום שהוצג (confirm + expectedAmountAgorot). אין חיוב בכרטיס */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    const res = await recordOverrun({
      appointmentId: (await params).id,
      adminId: admin.id,
      minutes: body.minutes,
      charge: body.charge,
      confirm: body.confirm,
      expectedAmountAgorot: body.expectedAmountAgorot,
      verifiedPriceAgorot: body.verifiedPriceAgorot,
      reason: body.reason,
    });
    return NextResponse.json(res);
  });
}
