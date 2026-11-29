import { NextResponse } from "next/server";
import { adminRoute } from "@/lib/finance/http";
import { quoteOverrun } from "@/lib/finance/booking-charges";

/** הצגת סכום החיוב היחסי בגין חריגה (קריאה בלבד), לפני אישור המנהל */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: false }, async () => {
    const minutes = Number(new URL(request.url).searchParams.get("minutes"));
    return NextResponse.json(await quoteOverrun({ appointmentId: (await params).id, minutes }));
  });
}
