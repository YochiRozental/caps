import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { cancelPackageWithRefund } from "@/lib/finance/package-admin";

/** ביטול כרטיסייה ע"י מנהל: איפוס היתרה + בקשת החזר ממתינה לטיפול ידני ב-Grow. סכום שונה מההצעה מחייב סיבת חריגה */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(
      await cancelPackageWithRefund({ packageId: (await params).id, adminId: admin.id, refundAgorot: body.refundAgorot, verifiedHourlyAgorot: body.verifiedHourlyAgorot, reason: body.reason, overrideReason: body.overrideReason, clientKey: body.clientKey })
    );
  });
}
