import { NextResponse } from "next/server";
import { messageBody } from "@/lib/booking-messages";
import { auth } from "@/auth";
import { restartPackagePurchase } from "@/lib/payments/packages";
import { errorResponse, getFlowProvider, notFound } from "@/lib/payments/flow";
import { VERIFY_UNAVAILABLE_CODE, VERIFY_UNAVAILABLE_MESSAGE, isTransientVerifyFailure, verifyFailureLogLine } from "@/lib/payments/verify-errors";

/**
 * "התחלת רכישה מחדש" של רכישת כרטיסייה פתוחה. מותר רק אחרי שהשרת אימת מול Grow שהרכישה לא שולמה; כשל זמני באימות
 * (503) או מצב קישור לא ידוע (409 LINK_UNKNOWN) אינם מסמנים דבר. לרכישה של המשתמש המחובר בלבד (אחרת 404).
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const provider = getFlowProvider();
  if (!provider) return notFound();
  const session = await auth();
  if (!session?.user) return NextResponse.json(messageBody("AUTH_REQUIRED"), { status: 401 });
  const { id } = await params;
  try {
    const result = await restartPackagePurchase({ userId: session.user.id, paymentId: id, provider });
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    if (isTransientVerifyFailure(err)) {
      console.error(verifyFailureLogLine(err, id));
      return NextResponse.json({ error: VERIFY_UNAVAILABLE_MESSAGE, code: VERIFY_UNAVAILABLE_CODE }, { status: 503 });
    }
    return errorResponse(err, { paymentAttempt: true });
  }
}
