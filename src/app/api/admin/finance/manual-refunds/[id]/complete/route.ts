import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { recordManualRefundCompleted } from "@/lib/finance/package-admin";

/** תיעוד החזר שבוצע בפועל ב-Grow: סכום, מועד ואסמכתה. פעם אחת לכל החזר */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(await recordManualRefundCompleted({ refundId: (await params).id, adminId: admin.id, amountAgorot: body.amountAgorot, refundedOn: body.refundedOn, reference: body.reference, note: body.note }));
  });
}
