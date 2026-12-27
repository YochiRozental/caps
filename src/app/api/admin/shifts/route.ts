import { NextResponse } from "next/server";
import { listShiftsAdmin } from "@/lib/shifts/views";
import { startShiftPurchase } from "@/lib/shifts/purchase";
import { adminPurchaseErrorResponse, adminPurchaseProvider } from "@/lib/shifts/admin-purchase-http";
import { withoutProviderInternals } from "@/lib/payments/flow";
import { gateProvider, mutationGuard, notFound, readJson, requireAdminUser, shiftErrorResponse, str } from "@/lib/shifts/http";
import type { RoomKey } from "@/generated/prisma/client";

/** כל המשמרות עם סינון לפי לקוח (שם/אימייל/טלפון), חדר, יום וסטטוס. הרשאת מנהל נבדקת בשרת מול המסד */
export async function GET(request: Request) {
  if (!gateProvider()) return notFound();
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const q = new URL(request.url).searchParams;
  const weekday = q.get("weekday");
  try {
    const rows = await listShiftsAdmin({
      status: q.get("status") || undefined,
      roomKey: q.get("roomKey") || undefined,
      weekday: weekday !== null && weekday !== "" && Number.isInteger(Number(weekday)) ? Number(weekday) : undefined,
      query: q.get("q") || undefined,
      userId: q.get("userId") || undefined,
    });
    return NextResponse.json({ shifts: rows });
  } catch (err) {
    return shiftErrorResponse(err);
  }
}

/**
 * פתיחת משמרת עבור לקוח ע"י מנהל: אותה רכישה כמו באתר, בעסקה אחת ב-Grow על מלוא הסכום. המשמרת נוצרת כממתינה לתשלום
 * (המפגשים שמורים לזמן ההחזקה) ומופעלת רק אחרי אימות התשלום בשרת. המחיר נקבע בשרת; אידמפוטנטי לפי clientKey.
 */
export async function POST(request: Request) {
  const gate = adminPurchaseProvider();
  if (gate.response) return gate.response;
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  const userId = str(body?.userId);
  const roomKey = str(body?.roomKey) as RoomKey | undefined;
  const windowId = str(body?.windowId);
  const startDate = str(body?.startDate);
  const clientKey = str(body?.clientKey);
  if (!userId || !roomKey || !windowId || !startDate || !clientKey) {
    return NextResponse.json({ error: "חסרים פרטים ליצירת המשמרת" }, { status: 400 });
  }
  try {
    const started = await startShiftPurchase({ userId, roomKey, windowId, startDate, clientKey, provider: gate.provider, adminId: admin.user.id });
    return NextResponse.json(withoutProviderInternals(started), { status: 201 });
  } catch (err) {
    return adminPurchaseErrorResponse(err);
  }
}
