import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { recordNoShow } from "@/lib/finance/booking-charges";

/** תיעוד אי הגעה. הזמנה שלא שולמה: חוב במחיר שסוכם בהזמנה, באישור מפורש ובסכום שהוצג. הזמנה ששולמה — ללא חיוב נוסף */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(
      await recordNoShow({ appointmentId: (await params).id, adminId: admin.id, reason: body.reason, confirm: body.confirm, expectedAmountAgorot: body.expectedAmountAgorot, verifiedPriceAgorot: body.verifiedPriceAgorot })
    );
  });
}
