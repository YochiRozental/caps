import { NextResponse } from "next/server";
import { requireActiveUser } from "@/lib/require-user";
import { financeErrorResponse, mutationGuard, readJson, str } from "@/lib/finance/http";
import { sendEntryCodeEmail, type SendResult } from "@/lib/entry-code-delivery";

const FAILURES: Record<Extract<SendResult, { ok: false }>["reason"], [status: number, error: string]> = {
  INVALID: [403, "לא ניתן לשלוח את הקוד ממסך זה"],
  LIMIT: [429, "הגעתם למספר השליחות המרבי להזמנה זו"],
  TOO_SOON: [429, "הקוד נשלח זה עתה. אפשר לנסות שוב בעוד דקה"],
  UNAVAILABLE: [409, "לא ניתן לשלוח כרגע: חסר קוד כניסה או כתובת מייל"],
  FAILED: [502, "שליחת המייל נכשלה. אפשר לנסות שוב"],
};

/** שליחת קוד הכניסה למייל של בעל ההזמנה. הנמען והקוד נקבעים בשרת; מהלקוח מתקבל רק האסימון של מסך האישור */
export async function POST(request: Request) {
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const authed = await requireActiveUser();
  if ("response" in authed) return authed.response;
  const body = await readJson(request);
  const grantId = str(body.grantId);
  const token = str(body.token);
  if (!grantId || !token) return NextResponse.json({ error: FAILURES.INVALID[1] }, { status: 400 });
  try {
    const result = await sendEntryCodeEmail({ grantId, token, viewerId: authed.user.id, isAdmin: authed.user.role === "ADMIN" });
    if (result.ok) return NextResponse.json({ ok: true });
    const [status, error] = FAILURES[result.reason];
    return NextResponse.json({ error, code: result.reason }, { status });
  } catch (err) {
    return financeErrorResponse(err);
  }
}
