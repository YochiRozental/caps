import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient, RoomKey } from "@/generated/prisma/client";
import type { PaymentProvider } from "@/lib/payments/provider";
import { computeAdminPrice } from "@/lib/payments/admin-pricing";
import { isRetroactive } from "@/lib/retroactive";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { isClosedDate } from "@/lib/opening-hours";

/**
 * הזמנה רטרואקטיבית ע"י מנהל, מקצה לקצה מול PostgreSQL מקומי ייעודי (RETRO_TEST_DATABASE_URL, מסד *_test בלבד), דרך
 * נתיבי השרת האמיתיים: הרשאות, חסימת לקוחות, חפיפות, כל אמצעי התשלום, ביטול כתיקון רישום, ושום הודעה ללקוח.
 * דורש --experimental-test-module-mocks.
 */
const testUrl = process.env.RETRO_TEST_DATABASE_URL;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** יום שני שעבר (לפני שבוע לפחות): עבר בוודאות, ואינו יום סגור */
const pastMonday = (() => {
  const d = new Date(Date.now() - 7 * DAY);
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
})();
const slot = (hour: number, minutes = 60) => {
  const startTime = new Date(`${pastMonday}T${String(hour).padStart(2, "0")}:00:00Z`);
  return { startTime, endTime: new Date(startTime.getTime() + minutes * 60_000) };
};

describe("הזמנה רטרואקטיבית: מול PostgreSQL מקומי", { skip: !testUrl && "RETRO_TEST_DATABASE_URL לא מוגדר" }, () => {
  let session: { user: { id: string; role: string; emailConfirmed?: boolean } } | null = null;
  let provider: PaymentProvider & { completeCheckout(id: string, outcome: "success"): unknown };
  let emails = 0;
  let calls = 0;
  const realFetch = globalThis.fetch;

  let prisma: PrismaClient;
  let booking: typeof import("@/lib/booking");
  let pay: typeof import("@/lib/payments/booking-payment");
  let pkgAdmin: typeof import("@/lib/finance/package-admin");
  const ids: Record<string, string> = {};
  let phoneSeq = 0;
  let n = 0;

  async function wipe() {
    await prisma.debtSettlement.deleteMany({});
    await prisma.payment.updateMany({ data: { debtId: null } });
    await prisma.debt.deleteMany({});
    await prisma.webhookEvent.deleteMany({});
    await prisma.refundReview.deleteMany({});
    await prisma.creditUsage.deleteMany({});
    await prisma.packageUsage.deleteMany({});
    await prisma.credit.deleteMany({});
    await prisma.refund.deleteMany({});
    await prisma.packageAdjustment.deleteMany({});
    await prisma.hoursPackage.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.appointment.deleteMany({});
    await prisma.mockProviderRecord.deleteMany({});
  }

  before(async () => {
    const parsed = new URL(testUrl!);
    if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test")) throw new Error("מסד בדיקות מקומי בלבד");
    process.env.DATABASE_URL = testUrl;
    process.env.FINANCE_ADMIN_ENABLED = "true";
    process.env.POLICY_AUTO_DEBTS_ENABLED = "true";
    mock.module("@/auth", { namedExports: { auth: async () => session } });
    mock.module("@/lib/payments/runtime", { namedExports: { getRuntimeProvider: () => provider } });
    mock.module("@/lib/email", {
      namedExports: { CONTACT_EMAIL: "office@test.local", isEmailConfigured: () => true, sendEmail: async () => void emails++ },
    });
    globalThis.fetch = (async () => {
      calls++;
      throw new Error("no network in tests");
    }) as typeof fetch;
    ({ prisma } = (await import("@/lib/prisma")) as { prisma: PrismaClient });
    booking = await import("@/lib/booking");
    pay = await import("@/lib/payments/booking-payment");
    pkgAdmin = await import("@/lib/finance/package-admin");
    await (await import("@/lib/rooms-db")).ensureRooms();
  });

  beforeEach(async () => {
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "retro " } } });
    const mk = async (k: string, extra: Record<string, unknown> = {}) => {
      ids[k] = (await prisma.user.create({ data: { name: `retro ${k}`, email: `retro-${k}@test.local`, phone: `050${String(7000000 + ++phoneSeq)}`, firstName: "retro", lastName: k, gender: "MALE", status: "APPROVED", adultDeclaredAt: new Date(), ...extra } as never })).id;
    };
    await mk("a", { idNumber: "000000018" });
    await mk("admin", { role: "ADMIN" });
    const { MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider");
    const { PrismaMockStore } = await import("@/lib/payments/mock-store");
    provider = new MockPaymentProvider("retro-test-secret-0123456789", new PrismaMockStore(prisma));
    session = null;
    emails = 0;
    calls = 0;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "retro " } } });
    await prisma.$disconnect();
  });

  const json = (url: string, body: unknown) =>
    new Request(`http://local.test${url}`, { method: "POST", headers: { "Content-Type": "application/json", Origin: "http://local.test" }, body: JSON.stringify(body) });
  const asAdmin = () => (session = { user: { id: ids.admin, role: "ADMIN" } });
  const asCustomer = (role = "CLIENT") => (session = { user: { id: ids.a, role } });
  const holdBody = (range: { startTime: Date; endTime: Date }, roomKey: RoomKey = "ROOM3") => ({ userId: ids.a, roomKey, startTime: range.startTime.toISOString(), endTime: range.endTime.toISOString(), allowPast: true, source: "ADMIN" });
  const adminHold = async (range = slot(9), roomKey: RoomKey = "ROOM3") => {
    asAdmin();
    const { POST } = await import("@/app/api/admin/payments/holds/route");
    const res = await POST(json("/api/admin/payments/holds", holdBody(range, roomKey)));
    return { status: res.status, body: (await res.json()) as { appointmentId: string; code?: string; error?: string } };
  };
  const held = async (range = slot(9), roomKey: RoomKey = "ROOM3") => {
    const r = await adminHold(range, roomKey);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body.appointmentId;
  };
  const appt = (id: string) => prisma.appointment.findUniqueOrThrow({ where: { id } });
  const price = async (id: string) => (await pay.quoteHold({ appointmentId: id, userId: ids.a, useBalance: false })).cashAgorot;
  const settle = async (id: string, method: "CASH" | "BANK_TRANSFER" | "DEFERRED", pricing: Parameters<typeof pay.settleHoldByAdmin>[0]["pricing"] = { mode: "REGULAR" }, expected?: number) =>
    pay.settleHoldByAdmin({
      appointmentId: id, adminId: ids.admin, method, provider, pricing, expectedFinalAgorot: expected ?? (await price(id)),
      ...(method === "DEFERRED" ? {} : { paidOn: pastMonday, reference: "TR-112233", confirmReceived: true }),
    });
  const cancel = (appointmentId: string, requester = { id: ids.admin, role: "ADMIN" }) => pay.cancelBooking({ appointmentId, requester, provider });
  const silent = () => assert.deepEqual([emails, calls], [0, 0], "לא נשלחה שום הודעה ולא בוצעה שום קריאה החוצה");

  test("רק מנהל: אנונימי 401, לקוח 403 גם כשה-session טוען מנהל; מנהל יוצר, ומועד היצירה נשמר בנפרד", async () => {
    const { POST } = await import("@/app/api/admin/payments/holds/route");
    assert.equal((await POST(json("/api/admin/payments/holds", holdBody(slot(9))))).status, 401);
    asCustomer("ADMIN");
    assert.equal((await POST(json("/api/admin/payments/holds", holdBody(slot(9))))).status, 403);
    assert.equal(await prisma.appointment.count(), 0);

    const before = Date.now();
    const a = await appt(await held());
    assert.equal(a.startTime.getTime(), slot(9).startTime.getTime());
    assert.ok(a.createdAt.getTime() >= before - 5_000, "createdAt הוא מועד היצירה בפועל");
    assert.equal(isRetroactive(a), true);
  });

  test("לקוח (אתר וטלפון) נשאר חסום מהזמנה בעבר, גם אם שולח allowPast או source", async () => {
    asCustomer();
    const { POST } = await import("@/app/api/payments/holds/route");
    const res = await POST(json("/api/payments/holds", holdBody(slot(9))));
    assert.equal(res.status, 409);
    assert.equal((await res.json()).code, "PAST_TIME");
    for (const source of ["WEB", "IVR"] as const) {
      await assert.rejects(booking.createBookingHold({ userId: ids.a, roomKey: "ROOM3", ...slot(9), source, allowPast: true }), { code: "PAST_TIME" });
      await assert.rejects(booking.createAppointment({ userId: ids.a, roomKey: "ROOM3", ...slot(9), source }), { code: "PAST_TIME" });
    }
    // גם מנהל: מסלולים שלא ביקשו במפורש נשארים כמקודם
    await assert.rejects(booking.createBookingHold({ userId: ids.a, roomKey: "ROOM3", ...slot(9), source: "ADMIN" }), { code: "PAST_TIME" });
    assert.equal(await prisma.appointment.count(), 0);
  });

  test("לקוח אינו יכול להשלים החזקה רטרואקטיבית שמנהל פתח עבורו (תשלום או יתרה)", async () => {
    await pkgAdmin.grantGiftPackage({ userId: ids.a, adminId: ids.admin, hours: 5, workshop: false, clientKey: `retro-gift-${n++}-abcdefgh` });
    const id = await held();
    const params = { params: Promise.resolve({ id }) };
    asCustomer();
    const confirm = await (await import("@/app/api/payments/holds/[id]/confirm-balance/route")).POST(json(`/api/payments/holds/${id}/confirm-balance`, {}), params);
    assert.equal(confirm.status, 403);
    const payRes = await (await import("@/app/api/payments/holds/[id]/pay/route")).POST(json(`/api/payments/holds/${id}/pay`, { useBalance: false, expectedAmountAgorot: 1_000_000 }), params);
    assert.equal(payRes.status, 403);
    assert.equal((await appt(id)).status, "PENDING_PAYMENT");
    assert.equal(await prisma.payment.count(), 0);

    asAdmin();
    const byAdmin = await (await import("@/app/api/admin/payments/holds/[id]/confirm-balance/route")).POST(json(`/api/admin/payments/holds/${id}/confirm-balance`, {}), params);
    assert.equal(byAdmin.status, 200);
    assert.deepEqual([(await appt(id)).status, (await appt(id)).paidFromBalanceMinutes], ["CONFIRMED", 60]);
    silent();
  });

  // שבת לפי שעון ירושלים (לא UTC): גם התחלה וגם סוף הטווח צריכים ליפול ביום פתוח
  const recentStart = new Date(Date.now() - 20 * 60_000);
  const onShabbat = [recentStart, new Date(recentStart.getTime() + HOUR)].some((d) => isClosedDate(jerusalemTodayIso(d)));
  test("שעה שכבר עברה היום", { skip: onShabbat && "שבת: אין הזמנות" }, async () => {
    const startTime = recentStart;
    const range = { startTime, endTime: new Date(startTime.getTime() + HOUR) };
    const id = await held(range);
    await settle(id, "CASH");
    assert.equal((await appt(id)).status, "CONFIRMED");
  });

  test("אין הזמנות כפולות: חפיפה נדחית גם בעבר, בחדר משותף ובשתי בקשות מקבילות", async () => {
    await settle(await held(slot(9)), "CASH");
    for (const range of [slot(9), slot(9, 30), slot(8, 90)]) {
      const r = await adminHold(range);
      assert.equal(r.status, 409);
      assert.equal(r.body.code, "ROOM_TAKEN");
    }
    const { CONFLICTING_ROOM_KEYS } = await import("@/lib/rooms");
    for (const key of CONFLICTING_ROOM_KEYS.ROOM3) assert.equal((await adminHold(slot(9), key)).body.code, "ROOM_TAKEN", key);
    const other = (await prisma.user.create({ data: { name: "retro b", email: "retro-b@test.local" } })).id;
    const both = await Promise.allSettled(
      [ids.a, other].map((userId) => booking.createBookingHold({ userId, roomKey: "ROOM3", ...slot(12), source: "ADMIN", allowPast: true }))
    );
    assert.equal(both.filter((r) => r.status === "fulfilled").length, 1);
  });

  for (const method of ["CASH", "BANK_TRANSFER", "DEFERRED"] as const) {
    test(`${method} עם מחיר ידני, ואז ביטול כתיקון רישום בלי חוב ביטול מאוחר`, async () => {
      const id = await held();
      const done = await settle(id, method, { mode: "MANUAL", finalAgorot: 1234 }, 1234);
      assert.equal(done.amountAgorot, 1234);
      assert.equal((await appt(id)).status, "CONFIRMED");
      silent();

      const outcome = (await cancel(id)).outcome;
      assert.equal(outcome, method === "DEFERRED" ? "CANCELLED_NO_PAYMENT" : "CANCELLED_REFUND_PENDING");
      const debts = await prisma.debt.findMany({});
      assert.deepEqual(debts.map((d) => d.status), method === "DEFERRED" ? ["WAIVED"] : []);
    });
  }

  test("אשראי עם הנחה באחוזים: מאושרת רק אחרי אישור הסליקה", async () => {
    const id = await held();
    const discounted = computeAdminPrice((await pay.quoteHold({ appointmentId: id, userId: ids.a, useBalance: false })).fullPriceAgorot, { mode: "PERCENT", percent: 10 })!.finalAgorot;
    await pay.startBookingPayment({ appointmentId: id, userId: ids.a, provider, useBalance: false, adminPricing: { adminId: ids.admin, input: { mode: "PERCENT", percent: 10 }, expectedFinalAgorot: discounted } });
    assert.equal((await appt(id)).status, "PENDING_PAYMENT");
    const p = await prisma.payment.findFirstOrThrow({ where: { appointmentId: id } });
    await provider.completeCheckout(p.providerPaymentId!, "success");
    await pay.finalizePayment({ paymentId: p.id, provider });
    assert.deepEqual([(await appt(id)).status, (await appt(id)).paidCashAgorot], ["CONFIRMED", discounted]);
    silent();
  });

  test("ביטול בנתיב המחיקה: מנהל אינו יוצר חוב על הזמנה רטרואקטיבית", async () => {
    const room = await prisma.room.findUniqueOrThrow({ where: { key: "ROOM3" } });
    const row = await prisma.appointment.create({ data: { userId: ids.a, roomId: room.id, ...slot(9), status: "CONFIRMED", source: "ADMIN", agreedPriceAgorot: 7500 } });
    await booking.cancelAppointment(row.id, { id: ids.admin, role: "ADMIN" });
    assert.equal((await appt(row.id)).status, "CANCELLED");
    assert.equal(await prisma.debt.count(), 0);
  });

  test("לקוח שמבטל הזמנה רטרואקטיבית לא מקבל את חריג התיקון", async () => {
    const id = await held();
    await settle(id, "CASH");
    assert.equal((await cancel(id, { id: ids.a, role: "CLIENT" })).outcome, "CANCELLED_NO_REFUND");
    assert.equal(await prisma.refund.count(), 0);
  });
});
