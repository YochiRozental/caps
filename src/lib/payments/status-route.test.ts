import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/**
 * GET /api/payments/[id] (בדיקת הסטטוס שדף החזרה מ-Grow שואל): רק בעל התשלום (או מנהל) מקבל תשובה; לקוח אחר מקבל
 * 404 זהה לתשלום שאינו קיים, והאימות מול הספק כלל לא רץ עבורו. פרמטרים בכתובת (למשל response=success שמזויף) אינם
 * משפיעים: התוצאה נקבעת רק ע"י finalizePayment (אימות שרת). בלי DB (דורש --experimental-test-module-mocks).
 */

type Sess = { user: { id: string; role: string } } | null;
let session: Sess = null;
let finalizeCalls: string[] = [];
let outcome = "PENDING";
const PAYMENTS: Record<string, { userId: string }> = { pay_owner_A1: { userId: "userA" } };

mock.module("@/auth", { namedExports: { auth: async () => session } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      // התפקיד והסטטוס נקראים מהמסד (לא מה-Session)
      user: { findUnique: async ({ where }: { where: { id: string } }) => ({ id: where.id, role: where.id === "admin1" ? "ADMIN" : "CLIENT", status: "APPROVED" }) },
      payment: {
        findUnique: async ({ where }: { where: { id: string } }) => PAYMENTS[where.id] ?? null,
        findUniqueOrThrow: async () => ({
          status: outcome === "PACKAGE_ACTIVATED" ? "SUCCEEDED" : "PENDING",
          purpose: "PACKAGE",
          amountAgorot: 30000,
          appointment: null,
          hoursPackage: outcome === "PACKAGE_ACTIVATED" ? { id: "pkg1", hours: 5, minutesRemaining: 300, expiresAt: new Date() } : null,
        }),
      },
    },
  },
});
mock.module("@/lib/payments/runtime", { namedExports: { getRuntimeProvider: () => ({ name: "make-grow", environment: "SANDBOX" }) } });
mock.module("@/lib/payments/booking-payment", {
  namedExports: {
    finalizePayment: async ({ paymentId }: { paymentId: string }) => {
      finalizeCalls.push(paymentId);
      return { outcome };
    },
  },
});

beforeEach(() => {
  session = null;
  finalizeCalls = [];
  outcome = "PENDING";
});

async function get(id: string, query = "") {
  const { GET } = await import("@/app/api/payments/[id]/route");
  const res = await GET(new Request(`http://localhost/api/payments/${id}${query}`), { params: Promise.resolve({ id }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

test("לא מחובר: 401, בלי אימות מול הספק", async () => {
  const r = await get("pay_owner_A1");
  assert.equal(r.status, 401);
  assert.deepEqual(finalizeCalls, []);
});

test("לקוח מחובר אחר: 404 זהה לתשלום שלא קיים, בלי אימות ובלי חשיפת פרטים", async () => {
  session = { user: { id: "userB", role: "CLIENT" } };
  const other = await get("pay_owner_A1");
  const missing = await get("pay_does_not_exist");
  assert.equal(other.status, 404);
  assert.deepEqual(other, missing);
  assert.deepEqual(finalizeCalls, []);
});

test("בעל התשלום: התשובה היא תוצאת אימות השרת; פרמטרים מזויפים בכתובת לא משנים אותה", async () => {
  session = { user: { id: "userA", role: "CLIENT" } };
  const r = await get("pay_owner_A1", "?response=success&status=SUCCEEDED&outcome=PACKAGE_ACTIVATED&hours=500");
  assert.equal(r.status, 200);
  assert.equal(r.body.outcome, "PENDING");
  assert.equal(r.body.package, null);
  assert.deepEqual(finalizeCalls, ["pay_owner_A1"]);
});

test("בעל התשלום אחרי אימות מוצלח: הכרטיסייה מוחזרת מהמסד", async () => {
  session = { user: { id: "userA", role: "CLIENT" } };
  outcome = "PACKAGE_ACTIVATED";
  const r = await get("pay_owner_A1");
  assert.equal(r.body.outcome, "PACKAGE_ACTIVATED");
  assert.equal((r.body.package as { hours: number }).hours, 5);
});

test("מנהל רשאי לצפות בסטטוס (לצורכי תמיכה)", async () => {
  session = { user: { id: "admin1", role: "ADMIN" } };
  assert.equal((await get("pay_owner_A1")).status, 200);
});
