import { NextResponse } from "next/server";
import { renewShift } from "@/lib/shifts/schedule";
import { gateProvider, mutationGuard, notFound, readJson, requireAdminUser, shiftErrorResponse, str } from "@/lib/shifts/http";

/** חידוש ססיה לתקופה נוספת של 12 מפגשים: באישור מפורש בלבד (confirm), במחיר הנוכחי של המשבצת. אין חידוש אוטומטי */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!gateProvider()) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  try {
    const res = await renewShift({ shiftId: (await params).id, adminId: admin.user.id, clientKey: str(body?.clientKey) ?? "", confirm: body?.confirm, startDate: str(body?.startDate) });
    return NextResponse.json(res, { status: 201 });
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
