import { NextResponse } from "next/server";
import { EMAIL_NOT_VERIFIED_BODY } from "@/lib/email-verification-policy";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import type { PaymentProvider } from "@/lib/payments/provider";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { ShiftError } from "@/lib/shifts/errors";
import { getShiftsProvider } from "@/lib/shifts/gate";
import { isOnlineShiftPurchaseAvailable } from "@/lib/payments/online-scope";
import { errorResponse as paymentErrorResponse } from "@/lib/payments/flow";
import { messageBody } from "@/lib/booking-messages";

/** עזרי נתיבי HTTP של משמרות: שער, הרשאות (נבדקות מול המסד, לא מול ה-JWT), הגנת CSRF ומיפוי שגיאות */

export const notFound = () => NextResponse.json(messageBody("NOT_FOUND"), { status: 404 });

/** ספק המשמרות כשהשער פתוח, אחרת null (והנתיב מחזיר 404 כאילו אינו קיים) */
export const gateProvider = (): PaymentProvider | null => getShiftsProvider();

type Auth<T> = ({ user: T } & { response?: undefined }) | { response: NextResponse; user?: undefined };

export async function requireClient(): Promise<Auth<{ id: string }>> {
  const session = await auth();
  if (!session?.user) return { response: NextResponse.json(messageBody("AUTH_REQUIRED"), { status: 401 }) };
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, role: true, status: true, mustChangePassword: true } });
  if (!user) return { response: NextResponse.json(messageBody("AUTH_REQUIRED"), { status: 401 }) };
  if (user.status === "BLOCKED") return { response: NextResponse.json(messageBody("ACCOUNT_BLOCKED"), { status: 403 }) };
  if (session.user.emailConfirmed === false) return { response: NextResponse.json(EMAIL_NOT_VERIFIED_BODY, { status: 403 }) };
  if (user.role !== "CLIENT") return { response: NextResponse.json(messageBody("FORBIDDEN"), { status: 403 }) };
  if (user.mustChangePassword) return { response: NextResponse.json(messageBody("PASSWORD_CHANGE_REQUIRED"), { status: 403 }) };
  return { user: { id: user.id } };
}

export async function requireAdminUser(): Promise<Auth<{ id: string }>> {
  const session = await auth();
  if (!session?.user) return { response: NextResponse.json(messageBody("AUTH_REQUIRED"), { status: 401 }) };
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { id: true, role: true, status: true } });
  if (user?.role !== "ADMIN" || user.status === "BLOCKED") return { response: NextResponse.json(messageBody("FORBIDDEN"), { status: 403 }) };
  return { user: { id: user.id } };
}

/** פעולת שינוי מחייבת אותו מקור ו-JSON (בנוסף לעוגיית ה-Session): הגנת CSRF */
export function mutationGuard(request: Request): NextResponse | null {
  if (!isSameOriginRequest(request)) return NextResponse.json(messageBody("BAD_REQUEST"), { status: 403 });
  if (!isJsonRequest(request)) return NextResponse.json(messageBody("BAD_REQUEST"), { status: 415 });
  return null;
}

const STATUS: Record<string, number> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  INVALID: 400,
  CONFLICT: 409,
  BLOCKED: 429,
};

export function shiftErrorResponse(err: unknown) {
  if (err instanceof ShiftError) {
    const headers: Record<string, string> = {};
    if (err.code === "BLOCKED" && err.details?.retryAfterSeconds) headers["Retry-After"] = String(err.details.retryAfterSeconds);
    return NextResponse.json({ error: err.message, code: err.code, ...(err.reason ? { reason: err.reason } : {}), ...(err.details ?? {}) }, { status: STATUS[err.code] ?? 400, headers });
  }
  // לא מחזירים פרטים פנימיים: הודעת שגיאה עלולה להכיל נתוני בקשה
  console.error("[shifts] unexpected error", err instanceof Error ? err.name : "unknown");
  return NextResponse.json(messageBody("GENERIC_ERROR"), { status: 500 });
}

export async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const body = await request.json().catch(() => null);
  return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

export const str = (v: unknown) => (typeof v === "string" ? v : undefined);
export const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) ? v : undefined);

/** ספק רכישת משמרת מקוונת: השער הכללי של המשמרות פתוח וגם ONLINE_SHIFT_PAYMENT_ENABLED. אחרת null (והנתיב מחזיר 404) */
export function purchaseGateProvider(): PaymentProvider | null {
  const provider = gateProvider();
  return provider && isOnlineShiftPurchaseAvailable(provider) ? provider : null;
}

/** שגיאות של שירות הרכישה: ShiftError (התנגשויות, זכאות) או PaymentFlowError (רכישה פתוחה, ספק) */
export function purchaseErrorResponse(err: unknown, opts: { paymentAttempt?: boolean } = { paymentAttempt: true }) {
  return err instanceof ShiftError ? shiftErrorResponse(err) : paymentErrorResponse(err, opts);
}
