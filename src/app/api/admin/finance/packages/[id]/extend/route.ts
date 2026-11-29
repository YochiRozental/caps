import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { extendPackageExpiry } from "@/lib/finance/package-admin";

/** הארכת תוקף כרטיסייה במקרה חריג: תאריך חדש + סיבה; ההיסטוריה נשמרת */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin }) => {
    const body = await readJson(request);
    return NextResponse.json(await extendPackageExpiry({ packageId: (await params).id, adminId: admin.id, newExpiresAt: body.newExpiresAt, reason: body.reason }));
  });
}
