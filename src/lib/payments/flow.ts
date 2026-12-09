import { NextResponse } from "next/server";
import { EMAIL_NOT_VERIFIED_BODY } from "@/lib/email-verification-policy";
import { auth } from "@/auth";
import { BookingError } from "@/lib/booking";
import { bookingErrorBody, messageBody } from "@/lib/booking-messages";
import { prisma } from "@/lib/prisma";
import { bookingBlockBody } from "@/lib/profile";
import { getRuntimeProvider } from "@/lib/payments/runtime";
import { PaymentFlowError } from "@/lib/payments/booking-payment";
import {
  PaymentError,
  WebhookVerificationError,
  type PaymentProvider,
} from "@/lib/payments/provider";

/**
 * שער לכל נקודות הקצה של זרימת התשלום. הזרימה פעילה רק כשיש ספק תקף לפי getPaymentProvider (Grow ישירות או דרך
 * Make). בלי ספק מוגדר כל הנתיבים מחזירים 404 כאילו אינם קיימים.
 */
export function getFlowProvider(): PaymentProvider | null {
  return getRuntimeProvider();
}

/**
 * האם המשתמש חייב לעבור את זרימת התשלום (החזקה + תשלום). אותה הכרעה כמו ב-GET /api/payments/status: יש ספק פעיל.
 * משמש לחסימת הזמנה ישירה (ללא תשלום) כשהזרימה פעילה.
 */
export function isPaymentFlowRequiredFor(): boolean {
  return !!getFlowProvider();
}

export function notFound() {
  return NextResponse.json(messageBody("NOT_FOUND"), { status: 404 });
}

/**
 * מסנן providerPaymentId מתוצאה שעומדת לחזור ללקוח ב-JSON. אצל Grow המזהה הזה הוא מידע פנימי בין השרת שלנו לבין
 * הספק (processId/processToken) שלפי התיעוד שלו אסור לחשוף ללקוח המשלם.
 */
export function withoutProviderInternals<T extends { providerPaymentId?: string | null }>(result: T): T {
  const { providerPaymentId, ...rest } = result;
  void providerPaymentId;
  return rest as T;
}

type SessionUser = { id: string; role: string };

/** משתמש מחובר שרשאי להזמין: פרטים מלאים ואושר, נבדק מול המסד (כמו ב-POST /api/appointments) */
export async function requireBookingUser(): Promise<
  { user: SessionUser } | { response: NextResponse }
> {
  const session = await auth();
  if (!session?.user)
    return {
      response: NextResponse.json(
        messageBody("AUTH_REQUIRED"),
        { status: 401 },
      ),
    };
  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!user)
    return {
      response: NextResponse.json(
        messageBody("AUTH_REQUIRED"),
        { status: 401 },
      ),
    };
  if (session.user.emailConfirmed === false)
    return { response: NextResponse.json(EMAIL_NOT_VERIFIED_BODY, { status: 403 }) };
  const block = bookingBlockBody(user);
  if (block) return { response: NextResponse.json(block, { status: 422 }) };
  if (user.status !== "APPROVED") {
    return {
      response: NextResponse.json(
        messageBody("NOT_APPROVED"),
        { status: 403 },
      ),
    };
  }
  return { user: { id: user.id, role: user.role } };
}

/** מנהל מחובר. התפקיד נבדק מול המסד ולא מול ה-JWT */
export async function requireAdminUser(): Promise<
  { user: SessionUser } | { response: NextResponse }
> {
  const session = await auth();
  if (!session?.user)
    return {
      response: NextResponse.json(messageBody("AUTH_REQUIRED"), { status: 401 }),
    };
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { id: true, role: true, status: true },
  });
  if (user?.role !== "ADMIN" || user.status === "BLOCKED")
    return {
      response: NextResponse.json(messageBody("FORBIDDEN"), { status: 403 }),
    };
  return { user };
}

/**
 * מנהל מחובר + הזמנה שנוצרה על ידי מנהל (source "ADMIN"). מחזיר את ה-userId של ההזמנה עצמה (הלקוח שעבורו
 * נקבעה ההזמנה) ולעולם לא את ה-userId של המנהל המחובר — כך שכל פעולה על ההזמנה (תשלום, יתרה, ביטול) משויכת ללקוח הנכון.
 */
export async function requireAdminAppointment(
  appointmentId: string,
): Promise<{ userId: string; adminId: string } | { response: NextResponse }> {
  const admin = await requireAdminUser();
  if ("response" in admin) return admin;
  const appointment = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: { userId: true, source: true },
  });
  if (!appointment || appointment.source !== "ADMIN") {
    return {
      response: NextResponse.json(
        messageBody("BOOKING_NOT_FOUND"),
        { status: 404 },
      ),
    };
  }
  return { userId: appointment.userId, adminId: admin.user.id };
}

/**
 * מיפוי שגיאות למסלולי התשלום. opts.paymentAttempt: הנתיב מבצע או מאמת ניסיון תשלום; כשל לא צפוי בו משאיר את מצב
 * התשלום לא ידוע, ולכן מוחזרת הודעה שאינה מעודדת תשלום חוזר (ולא GENERIC_ERROR).
 */
export function errorResponse(err: unknown, opts: { paymentAttempt?: boolean } = {}) {
  if (err instanceof PaymentFlowError) {
    const status = {
      NOT_FOUND: 404,
      FORBIDDEN: 403,
      EXPIRED: 410,
      INVALID: 400,
      CONFLICT: 409,
      INSUFFICIENT_BALANCE: 409,
      PLAN_CHANGED: 409,
      PROVIDER_ERROR: 502,
      PURCHASE_OPEN: 409,
      LINK_UNKNOWN: 409,
    }[err.code];
    return NextResponse.json(
      { error: err.message, code: err.code, ...(err.reason ? { reason: err.reason } : {}) },
      { status },
    );
  }
  if (err instanceof BookingError)
    return NextResponse.json(bookingErrorBody(err), { status: 409 });
  if (err instanceof WebhookVerificationError)
    return NextResponse.json(messageBody("BAD_REQUEST"), { status: 401 });
  // לא מחזירים פרטי שגיאה פנימיים ללקוח
  // שם המחלקה מכווץ בבילד (למשל "t") ולכן חסר ערך; הודעות PaymentError נכתבות אצלנו בלי סודות, ולכן נרשמות
  console.error(
    "[payments] unexpected error",
    err instanceof PaymentError ? `PaymentError: ${err.message.slice(0, 200)}` : err instanceof Error ? err.name : "unknown",
  );
  return NextResponse.json(messageBody(opts.paymentAttempt ? "PAYMENT_ERROR_UNKNOWN" : "GENERIC_ERROR"), { status: 500 });
}
