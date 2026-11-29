import { NextResponse } from "next/server";
import { adminRoute } from "@/lib/finance/http";
import { listManualRefundQueue } from "@/lib/finance/package-admin";

/** עסקאות הממתינות לטיפול ידני בהחזר ב-Grow (Make אינו תומך בהחזרים) */
export async function GET(request: Request) {
  return adminRoute(request, { write: false }, async () => NextResponse.json({ refunds: await listManualRefundQueue() }));
}
