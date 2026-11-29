import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/**
 * הרשאות מנהל לנתיבי המדיניות החדשים (אי הגעה, חריגה, ביטול ע"י הקפסולה, העברת חדר, כרטיסיות, החזרים ידניים):
 * לא מחובר = 401, לקוח = 403 (התפקיד נבדק מול המסד ולא מול ה-session), בקשה ממקור זר = 403, והשירות לא נקרא כלל.
 * מנהל מאומת מגיע לשירות. בלי ספק תשלום פעיל (שער סגור) = 404. דורש --experimental-test-module-mocks.
 */
let session: { user: { id: string; role: string } } | null = null;
let dbRole: string = "CLIENT";
let gateOpen = true;
const calls: string[] = [];
const fake = (name: string) => async () => {
  calls.push(name);
  return { ok: true };
};

mock.module("@/auth", { namedExports: { auth: async () => session } });
mock.module("@/lib/prisma", { namedExports: { prisma: { user: { findUnique: async () => (session ? { id: session.user.id, role: dbRole } : null) } } } });
mock.module("@/lib/finance/gate", { namedExports: { getFinanceProvider: () => (gateOpen ? { name: "make-grow" } : null) } });
mock.module("@/lib/finance/booking-charges", {
  namedExports: { recordNoShow: fake("noShow"), recordOverrun: fake("overrun"), quoteOverrun: fake("quote"), cancelByCapsule: fake("capsule"), transferAppointmentRoom: fake("transfer") },
});
mock.module("@/lib/finance/package-admin", {
  namedExports: {
    extendPackageExpiry: fake("extend"),
    transferPackageBalance: fake("pkgTransfer"),
    quotePackageRefund: fake("refundQuote"),
    cancelPackageWithRefund: fake("pkgCancel"),
    activateManualPurchase: fake("manual"),
    listManualRefundQueue: fake("refundQueue"),
    recordManualRefundCompleted: fake("refundDone"),
  },
});

const ORIGIN = "http://local.test";
const req = (path: string, method = "POST", origin = ORIGIN) =>
  new Request(`${ORIGIN}${path}`, { method, headers: { "Content-Type": "application/json", Origin: origin, Host: "local.test" }, body: method === "GET" ? undefined : "{}" });
const params = { params: Promise.resolve({ id: "x1" }) };

const routes: { name: string; load: () => Promise<{ POST?: (r: Request, p: typeof params) => Promise<Response>; GET?: (r: Request, p: typeof params) => Promise<Response> }>; method: "POST" | "GET" }[] = [
  { name: "noShow", load: () => import("@/app/api/admin/finance/bookings/[id]/no-show/route"), method: "POST" },
  { name: "overrun", load: () => import("@/app/api/admin/finance/bookings/[id]/overrun/route"), method: "POST" },
  { name: "capsule", load: () => import("@/app/api/admin/finance/bookings/[id]/capsule-cancel/route"), method: "POST" },
  { name: "transfer", load: () => import("@/app/api/admin/finance/bookings/[id]/transfer/route"), method: "POST" },
  { name: "extend", load: () => import("@/app/api/admin/finance/packages/[id]/extend/route"), method: "POST" },
  { name: "pkgTransfer", load: () => import("@/app/api/admin/finance/packages/[id]/transfer/route"), method: "POST" },
  { name: "pkgCancel", load: () => import("@/app/api/admin/finance/packages/[id]/cancel/route"), method: "POST" },
  { name: "refundDone", load: () => import("@/app/api/admin/finance/manual-refunds/[id]/complete/route"), method: "POST" },
  { name: "refundQueue", load: () => import("@/app/api/admin/finance/manual-refunds/route"), method: "GET" },
];

async function call(r: (typeof routes)[number], origin = ORIGIN) {
  const mod = await r.load();
  const handler = (r.method === "GET" ? mod.GET : mod.POST)!;
  return handler(req("/api/x", r.method, origin), params);
}

beforeEach(() => {
  session = null;
  dbRole = "CLIENT";
  gateOpen = true;
  calls.length = 0;
});

test("נתיבי מדיניות למנהל: לא מחובר 401, לקוח 403 (גם אם ה-session טוען ADMIN), והשירות לא נקרא", async () => {
  for (const r of routes) {
    session = null;
    assert.equal((await call(r)).status, 401, r.name);
    session = { user: { id: "c1", role: "ADMIN" } }; // ה-JWT טוען מנהל, אבל במסד הוא לקוח
    dbRole = "CLIENT";
    assert.equal((await call(r)).status, 403, r.name);
  }
  assert.deepEqual(calls, []);
});

test("נתיבי כתיבה דוחים בקשה ממקור זר (CSRF) גם למנהל; שער סגור = 404; מנהל מאומת מגיע לשירות", async () => {
  session = { user: { id: "a1", role: "ADMIN" } };
  dbRole = "ADMIN";
  for (const r of routes.filter((x) => x.method === "POST")) {
    assert.equal((await call(r, "https://evil.example")).status, 403, r.name);
  }
  assert.deepEqual(calls, []);
  gateOpen = false;
  assert.equal((await call(routes[0])).status, 404);
  gateOpen = true;
  for (const r of routes) assert.equal((await call(r)).status, 200, r.name);
  assert.deepEqual(calls, routes.map((r) => r.name));
});
