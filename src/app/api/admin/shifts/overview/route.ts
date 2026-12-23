import { NextResponse } from "next/server";
import { listBookableCustomers, listPendingShiftRequests, recentCronRuns } from "@/lib/shifts/views";
import { isOnlineShiftPurchaseAvailable } from "@/lib/payments/online-scope";
import { gateProvider, notFound, requireAdminUser, shiftErrorResponse } from "@/lib/shifts/http";

/** תמונת מצב למנהל: בקשות פתוחות, לקוחות מאושרים לשיבוץ, והרצות תחזוקה אחרונות */
export async function GET() {
  const provider = gateProvider();
  if (!provider) return notFound();
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    const [requests, customers, runs] = await Promise.all([listPendingShiftRequests(), listBookableCustomers(), recentCronRuns(8)]);
    return NextResponse.json({ requests, customers, runs, purchaseAvailable: isOnlineShiftPurchaseAvailable(provider) });
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
