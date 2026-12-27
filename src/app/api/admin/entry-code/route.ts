import { NextResponse } from "next/server";
import { financeErrorResponse, mutationGuard, readJson, requireAdminUser } from "@/lib/finance/http";
import { parseOrderRef, prepareAdminDelivery } from "@/lib/entry-code-delivery";

/**
 * אחרי שמנהל השלים הזמנה עבור לקוח: האם להציג כפתור שליחה, ואסימון לשליחה. הקוד עצמו אינו מוחזר כאן.
 */
export async function POST(request: Request) {
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const ref = parseOrderRef(await readJson(request));
  if (!ref) return NextResponse.json({ error: "נתונים לא תקינים" }, { status: 400 });
  try {
    return NextResponse.json({ delivery: await prepareAdminDelivery(ref, admin.user.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return financeErrorResponse(err);
  }
}
