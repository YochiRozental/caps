import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { createLateCancelDebtManually } from "@/lib/finance/booking-charges";

/** יצירה ידנית של חוב ביטול מאוחר (מנגנון אוטומטי כבוי / הזמנה ישנה ללא מחיר שמור), באישור מפורש ובסכום שהוצג */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(
      await createLateCancelDebtManually({ appointmentId: (await params).id, adminId: admin.id, verifiedPriceAgorot: body.verifiedPriceAgorot, confirm: body.confirm, expectedAmountAgorot: body.expectedAmountAgorot, reason: body.reason })
    );
  });
}
