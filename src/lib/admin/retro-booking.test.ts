import { after, before, beforeEach, describe, mock, test } from "node:test";
import { dayLimit } from "@/lib/shabbat/rules";
import assert from "node:assert/strict";
import type { PrismaClient, RoomKey } from "@/generated/prisma/client";
import type { PaymentProvider } from "@/lib/payments/provider";
import { computeAdminPrice } from "@/lib/payments/admin-pricing";
import { isRetroactive } from "@/lib/retroactive";
import { shabbatViolation } from "@/lib/shabbat/rules";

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
  while (d.getUTCDay() !== 1 || dayLimit(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() - 1);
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
    await prisma.entryCodeGrant.deleteMany({});
    await prisma.systemSetting.deleteMany({});
    await prisma.promotion.deleteMany({ where: { title: "retro once" } });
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
  const onShabbat = shabbatViolation(recentStart, new Date(recentStart.getTime() + HOUR)) !== null;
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

  // ───────────── קוד כניסה ─────────────

  test("קוד כניסה: להזמנה שהסתיימה אין כפתור ואין שליחה, גם לאסימון שהוכן לפני הסיום", async () => {
    const delivery = await import("@/lib/entry-code-delivery");
    await (await import("@/lib/entry-code")).setEntryCode(ids.admin, "4821#");
    const id = await held();
    await settle(id, "CASH");
    const order = { kind: "BOOKING" as const, appointmentId: id };
    const sent: unknown[] = [];
    const send = (async (m: unknown) => void sent.push(m)) as unknown as typeof import("@/lib/email").sendEmail;

    asAdmin();
    const { POST } = await import("@/app/api/admin/entry-code/route");
    const req = json("/api/admin/entry-code", order);
    req.headers.set("sec-fetch-site", "same-origin");
    const res = await POST(req);
    assert.deepEqual([res.status, (await res.json()).delivery], [200, null]);
    assert.equal(await delivery.revealEntryCode(order, ids.a), null);
    assert.equal(await prisma.entryCodeGrant.count(), 0);

    // הזמנה שעדיין לא הסתיימה מקבלת כפתור; אחרי שהסתיימה אותו אסימון כבר לא שולח
    await prisma.appointment.update({ where: { id }, data: { endTime: new Date(Date.now() + HOUR) } });
    const prepared = await delivery.prepareAdminDelivery(order, ids.admin);
    assert.ok(prepared);
    await prisma.appointment.update({ where: { id }, data: { endTime: new Date(Date.now() - 60_000) } });
    assert.deepEqual(await delivery.sendEntryCodeEmail({ ...prepared, viewerId: ids.admin, isAdmin: true }, send), { ok: false, reason: "INVALID" });
    assert.equal(sent.length, 0);
    silent();
  });

  // ───────────── גביית חוב ─────────────

  const debtFor = async (appointmentId: string) => prisma.debt.findFirstOrThrow({ where: { appointmentId } });

  test("חוב של הזמנה רטרואקטיבית נגבה בחלקים במזומן ובהעברה, עד לסגירה", async () => {
    const debts = await import("@/lib/finance/debts");
    const id = await held();
    await settle(id, "DEFERRED");
    const d = await debtFor(id);
    const part = (amountAgorot: number, method: "CASH" | "BANK_TRANSFER", key: string) =>
      debts.settleDebtExternal({ debtId: d.id, adminId: ids.admin, amountAgorot, method, reference: "TR-445566", confirmedExternalPayment: true, clientKey: `retro-debt-${key}-abcdefgh` });
    await part(1000, "CASH", "one");
    assert.equal((await debtFor(id)).status, "OPEN");
    await part(d.amountAgorot - 1000, "BANK_TRANSFER", "two");
    const closed = await debtFor(id);
    assert.deepEqual([closed.status, closed.paidAgorot], ["PAID", d.amountAgorot]);
    assert.equal(await prisma.payment.count({ where: { debtId: d.id, status: "SUCCEEDED" } }), 2);
    silent();
  });

  test("חוב של הזמנה רטרואקטיבית נגבה באשראי: נסגר רק אחרי אישור הסליקה", async () => {
    const debtPay = await import("@/lib/payments/debt-payment");
    const id = await held();
    await settle(id, "DEFERRED");
    const d = await debtFor(id);
    const link = await debtPay.startDebtCardPayment({ debtId: d.id, adminId: ids.admin, provider });
    await pay.finalizePayment({ paymentId: link.paymentId, provider });
    assert.equal((await debtFor(id)).status, "OPEN");
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: link.paymentId } });
    await provider.completeCheckout(p.providerPaymentId!, "success");
    await pay.finalizePayment({ paymentId: link.paymentId, provider });
    assert.equal((await debtFor(id)).status, "PAID");
    silent();
  });

  // ───────────── היסטוריה ודוחות ─────────────

  test("ההזמנה מופיעה אצל הלקוח, ברשימת הניהול, בכרטיס הלקוח ובדוחות הכספיים", async () => {
    const overview = await import("@/lib/finance/overview");
    const paid = await held(slot(9));
    await settle(paid, "CASH");
    const owed = await held(slot(11));
    await settle(owed, "DEFERRED");

    asCustomer();
    const mine = (await (await (await import("@/app/api/appointments/route")).GET()).json()) as { id: string; status: string }[];
    assert.deepEqual(mine.map((a) => [a.id, a.status]), [[owed, "CONFIRMED"], [paid, "CONFIRMED"]]);

    asAdmin();
    const { GET } = await import("@/app/api/admin/appointments/route");
    const listed = JSON.stringify(await (await GET(new Request("http://local.test/api/admin/appointments"))).json());
    assert.ok(listed.includes(paid) && listed.includes(owed));

    const card = (await overview.getCustomerFinance(ids.a))!;
    assert.deepEqual(card.appointments.map((a) => a.id), [owed, paid]);
    assert.equal(card.debts.length, 1);
    assert.equal(card.payments.filter((p) => p.status === "SUCCEEDED").length, 1);

    const ledger = await overview.getLedger({ userId: ids.a, from: new Date(Date.now() - HOUR) });
    assert.equal(ledger.filter((r) => r.type === "PAYMENT" && r.status === "SUCCEEDED").length, 1);
    assert.equal((await overview.getFinanceOverview()).debts.openCount, 1);
  });

  // ───────────── מחיר ידני ומבצעים ─────────────

  const benefits = async () => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: ids.a } });
    const rows = await prisma.promotionRedemption.findMany({ where: { userId: ids.a } });
    return { introUsed: u.trialDiscountUsedAt, introReserved: u.trialDiscountReservedAppointmentId, once: rows.filter((r) => r.usedAt || r.reservedAppointmentId).length };
  };
  const untouched = { introUsed: null, introReserved: null, once: 0 };
  const oncePromotion = () =>
    prisma.promotion.create({ data: { title: "retro once", discountLabel: "מבצע", discountType: "PERCENT", discountValue: 40, appliesToBooking: true, cardIds: [], usageLimit: "ONCE", active: true } });

  for (const method of ["CASH", "BANK_TRANSFER", "DEFERRED", "CARD"] as const) {
    for (const promotion of ["INTRO", "ONCE"] as const) {
      test(`מחיר ידני ב-${method} אינו שומר ואינו מנצל זכאות (${promotion})`, async () => {
        if (promotion === "ONCE") await oncePromotion();
        const id = await held();
        const manual = { mode: "MANUAL" as const, finalAgorot: 1234 };
        if (method === "CARD") {
          const started = await pay.startBookingPayment({ appointmentId: id, userId: ids.a, provider, useBalance: false, adminPricing: { adminId: ids.admin, input: manual, expectedFinalAgorot: 1234 } });
          assert.deepEqual(await benefits(), untouched);
          await provider.completeCheckout(started.providerPaymentId, "success");
          await pay.finalizePayment({ paymentId: started.paymentId, provider });
        } else {
          await settle(id, method, manual, 1234);
        }
        assert.equal((await appt(id)).status, "CONFIRMED");
        assert.deepEqual(await benefits(), untouched);
      });
    }
  }

  test("ביקורת: באותם תנאים, מחיר רגיל כן מנצל את הזכאות", async () => {
    await oncePromotion();
    await settle(await held(), "CASH");
    assert.notDeepEqual(await benefits(), untouched);
  });
});
