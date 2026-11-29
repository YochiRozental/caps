import { NextResponse } from "next/server";
import { adminRoute, readJson, str } from "@/lib/finance/http";
import { transferPackageBalance } from "@/lib/finance/package-admin";

/** העברת יתרה (מלאה/חלקית) ללקוח אחר, באישור מנהל. שומרת סוג ותוקף; התשלום המקורי נשאר אצל הרוכש */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(await transferPackageBalance({ packageId: (await params).id, adminId: admin.id, toUserId: str(body.toUserId) ?? "", minutes: body.minutes, reason: body.reason, clientKey: body.clientKey }));
  });
}
