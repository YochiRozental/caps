import { NextResponse } from "next/server";
import { adminRoute } from "@/lib/finance/http";
import { quotePackageRefund } from "@/lib/finance/package-admin";

/** מחשבון החזר לכרטיסייה שנוצלה חלקית (הצעה בלבד). ?verifiedHourlyAgorot= לכרטיסייה ישנה ללא snapshot */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: false }, async () => {
    const raw = new URL(request.url).searchParams.get("verifiedHourlyAgorot");
    return NextResponse.json(await quotePackageRefund({ packageId: (await params).id, verifiedHourlyAgorot: raw === null ? undefined : Number(raw) }));
  });
}
