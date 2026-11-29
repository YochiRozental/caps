import { NextResponse } from "next/server";
import { adminRoute } from "@/lib/finance/http";
import { quoteOverrun } from "@/lib/finance/booking-charges";

/** הצגת סכום החיוב היחסי בגין חריגה (קריאה בלבד), לפי התעריף שסוכם בהזמנה, לפני אישור המנהל */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: false }, async () => {
    const sp = new URL(request.url).searchParams;
    const raw = sp.get("verifiedPriceAgorot");
    return NextResponse.json(await quoteOverrun({ appointmentId: (await params).id, minutes: Number(sp.get("minutes")), verifiedPriceAgorot: raw ? Number(raw) : undefined }));
  });
}
