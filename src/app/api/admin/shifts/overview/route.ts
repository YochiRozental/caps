import { NextResponse } from "next/server";
import { listBookableCustomers, listPendingShiftRequests, recentCronRuns } from "@/lib/shifts/views";
import { gateProvider, notFound, requireAdminUser, shiftErrorResponse } from "@/lib/shifts/http";

/** תמונת מצב למנהל: בקשות פתוחות, לקוחות מאושרים לשיבוץ, והרצות חיוב אחרונות */
export async function GET() {
  if (!gateProvider()) return notFound();
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    const [requests, customers, runs] = await Promise.all([listPendingShiftRequests(), listBookableCustomers(), recentCronRuns(8)]);
    return NextResponse.json({ requests, customers, runs });
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
