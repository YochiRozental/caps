import { NextResponse } from "next/server";
import { adminRoute } from "@/lib/finance/http";
import { quoteNoShow } from "@/lib/finance/booking-charges";

/** הסכום שייגבה באי הגעה (קריאה בלבד). ?verifiedPriceAgorot= להזמנה ישנה ללא מחיר שמור */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: false }, async () => {
    const raw = new URL(request.url).searchParams.get("verifiedPriceAgorot");
    return NextResponse.json(await quoteNoShow({ appointmentId: (await params).id, verifiedPriceAgorot: raw ? Number(raw) : undefined }));
  });
}
