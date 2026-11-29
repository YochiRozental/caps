import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { transferAppointmentRoom } from "@/lib/finance/booking-charges";

/** העברת הזמנה לחדר חלופי באותה קטגוריית מחיר, עם בדיקת זמינות ומניעת התנגשויות */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(await transferAppointmentRoom({ appointmentId: (await params).id, adminId: admin.id, toRoomKey: body.toRoomKey, reason: body.reason }));
  });
}
