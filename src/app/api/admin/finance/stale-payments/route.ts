import { NextResponse } from "next/server";
import { adminRoute } from "@/lib/finance/http";
import { listStalePendingPayments } from "@/lib/payments/stale-pending";

/** תשלומים שממתינים מעל 48 שעות ועברו אימות אחרון ללא הכרעה: לבירור ידני מול Grow */
export async function GET(request: Request) {
  return adminRoute(request, { write: false }, async () => NextResponse.json({ payments: await listStalePendingPayments() }));
}
