import { NextResponse } from "next/server";
import { requireActiveUser } from "@/lib/require-user";
import { mutationGuard, readJson, financeErrorResponse } from "@/lib/finance/http";
import { parseOrderRef, revealEntryCode } from "@/lib/entry-code-delivery";

/**
 * חשיפה חד-פעמית של קוד הכניסה למזמין, ממסך האישור הראשוני. POST ולא GET: הקריאה צורכת את החשיפה ואינה נשמרת במטמון.
 * כל מצב שאין בו מה להציג מחזיר את אותה תשובה ריקה.
 */
export async function POST(request: Request) {
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const authed = await requireActiveUser();
  if ("response" in authed) return authed.response;
  const ref = parseOrderRef(await readJson(request));
  if (!ref) return NextResponse.json({ error: "נתונים לא תקינים" }, { status: 400 });
  try {
    return NextResponse.json({ reveal: await revealEntryCode(ref, authed.user.id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return financeErrorResponse(err);
  }
}
