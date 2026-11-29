import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { cancelByCapsule } from "@/lib/finance/booking-charges";

/** ביטול ביוזמת הקפסולה: החזר מלא/החזרת שעות ללא קשר ל-24 שעות. החזר כספי דרך Make ממתין לטיפול ידני ב-Grow */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin, provider }) => {
    const body = await readJson(request);
    return NextResponse.json(await cancelByCapsule({ appointmentId: (await params).id, adminId: admin.id, provider, reason: body.reason }));
  });
}
