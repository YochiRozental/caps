import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { recordNoShow } from "@/lib/finance/booking-charges";

/** תיעוד אי הגעה. הזמנה שלא שולמה מקבלת חוב במחיר המלא; הזמנה ששולמה/נוצלו לה שעות — ללא חיוב או ניכוי נוסף */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(await recordNoShow({ appointmentId: (await params).id, adminId: admin.id, reason: body.reason }));
  });
}
