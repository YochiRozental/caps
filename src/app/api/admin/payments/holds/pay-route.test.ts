import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/**
 * הרשאות ואכיפה בצד השרת של נתיב התשלום להזמנה ידנית (POST /api/admin/payments/holds/[id]/pay), כולל תמחור מנהל:
 * לא מחובר 401, לקוח 403 (התפקיד נבדק מול המסד), הזמנה שאינה של מנהל 404, תמחור לא תקין 400 והשירות לא נקרא,
 * ומנהל תקין מגיע לשירות עם מזהה המנהל ועם הלקוח של ההזמנה (לא המנהל). נתיב הלקוח אינו מעביר תמחור כלל.
 * דורש --experimental-test-module-mocks.
 */
let session: { user: { id: string; role: string } } | null = null;
let dbRole = "CLIENT";
let apptSource = "ADMIN";
const started: Record<string, unknown>[] = [];

mock.module("@/auth", { namedExports: { auth: async () => session } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      user: { findUnique: async () => (session ? { id: session.user.id, role: dbRole } : null) },
      appointment: { findUnique: async () => ({ userId: "customer-1", source: apptSource }) },
    },
  },
});
class PaymentFlowError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
  }
}
mock.module("@/lib/payments/runtime", { namedExports: { getRuntimeProvider: () => ({ name: "make-grow" }) } });
mock.module("@/lib/payments/booking-payment", {
  namedExports: {
    PaymentFlowError,
    startBookingPayment: async (params: Record<string, unknown>) => {
      started.push(params);
      return { paymentId: "p1", providerPaymentId: "secret", checkoutUrl: "https://pay.example/x", amountAgorot: 5000, packageMinutes: 0 };
    },
  },
});

const params = { params: Promise.resolve({ id: "appt12345" }) };
const post = (body: unknown) =>
  new Request("http://local.test/api/admin/payments/holds/appt12345/pay", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  session = null;
  dbRole = "CLIENT";
  apptSource = "ADMIN";
  started.length = 0;
});

test("תשלום הזמנה ידנית: לא מחובר 401, לקוח 403 (גם אם ה-session טוען מנהל), והשירות לא נקרא", async () => {
  const { POST } = await import("@/app/api/admin/payments/holds/[id]/pay/route");
  assert.equal((await POST(post({ useBalance: false, pricing: { mode: "MANUAL", finalAgorot: 100 } }), params)).status, 401);
  session = { user: { id: "c1", role: "ADMIN" } };
  dbRole = "CLIENT";
  assert.equal((await POST(post({ useBalance: false, pricing: { mode: "MANUAL", finalAgorot: 100 } }), params)).status, 403);
  assert.equal(started.length, 0);
});

test("מנהל מול הזמנה שלא נוצרה על ידי מנהל: 404", async () => {
  const { POST } = await import("@/app/api/admin/payments/holds/[id]/pay/route");
  session = { user: { id: "a1", role: "ADMIN" } };
  dbRole = "ADMIN";
  apptSource = "WEB";
  assert.equal((await POST(post({ useBalance: false }), params)).status, 404);
  assert.equal(started.length, 0);
});

test("תמחור לא תקין נדחה 400 לפני כל פנייה לשירות", async () => {
  const { POST } = await import("@/app/api/admin/payments/holds/[id]/pay/route");
  session = { user: { id: "a1", role: "ADMIN" } };
  dbRole = "ADMIN";
  for (const pricing of [{ mode: "FREE" }, { mode: "MANUAL" }, { mode: "MANUAL", finalAgorot: "50" }, { mode: "PERCENT", percent: "10" }, "x"]) {
    assert.equal((await POST(post({ useBalance: false, pricing }), params)).status, 400, JSON.stringify(pricing));
  }
  assert.equal((await POST(post({ useBalance: false, pricing: { mode: "MANUAL", finalAgorot: 5000, expectedFinalAgorot: 50.5 } }), params)).status, 400);
  assert.equal(started.length, 0);
});

test("מנהל תקין: השירות מקבל את מזהה המנהל, את הלקוח של ההזמנה, את הוראת התמחור ואת הסכום שהוצג; בלי providerPaymentId בתשובה", async () => {
  const { POST } = await import("@/app/api/admin/payments/holds/[id]/pay/route");
  session = { user: { id: "a1", role: "ADMIN" } };
  dbRole = "ADMIN";
  const res = await POST(post({ useBalance: false, pricing: { mode: "PERCENT", percent: 20, expectedFinalAgorot: 6000 } }), params);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.providerPaymentId, undefined);
  assert.equal(started.length, 1);
  assert.equal(started[0].userId, "customer-1");
  assert.equal(started[0].useBalance, false);
  assert.deepEqual(started[0].adminPricing, { adminId: "a1", input: { mode: "PERCENT", percent: 20 }, expectedFinalAgorot: 6000 });
});

test("בלי pricing: מחיר רגיל (REGULAR), וללא expectedFinalAgorot", async () => {
  const { POST } = await import("@/app/api/admin/payments/holds/[id]/pay/route");
  session = { user: { id: "a1", role: "ADMIN" } };
  dbRole = "ADMIN";
  assert.equal((await POST(post({ useBalance: false }), params)).status, 200);
  assert.deepEqual(started[0].adminPricing, { adminId: "a1", input: { mode: "REGULAR" }, expectedFinalAgorot: undefined });
});

test("נתיב הלקוח אינו מעביר תמחור גם אם הלקוח שולח pricing בגוף הבקשה", async () => {
  mock.module("@/lib/payments/flow", {
    namedExports: {
      getFlowProvider: () => ({ name: "make-grow" }),
      notFound: () => new Response("{}", { status: 404 }),
      requireBookingUser: async () => ({ user: { id: "c1", role: "CLIENT" } }),
      withoutProviderInternals: (x: unknown) => x,
      errorResponse: () => new Response("{}", { status: 500 }),
    },
  });
  const { POST } = await import("@/app/api/payments/holds/[id]/pay/route");
  const res = await POST(post({ useBalance: false, expectedAmountAgorot: 5000, pricing: { mode: "MANUAL", finalAgorot: 100 } }), params);
  assert.equal(res.status, 200);
  assert.equal(started.at(-1)!.adminPricing, undefined);
  // בקשה בלי הסכום שאושר אינה מגיעה לשירות (לא ניתן לדלג על ההשוואה)
  const before = started.length;
  await POST(post({ useBalance: false }), params);
  assert.equal(started.length, before);
  assert.equal(started.at(-1)!.userId, "c1");
});
