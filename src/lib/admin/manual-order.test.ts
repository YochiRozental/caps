import { after, before, beforeEach, describe, test } from "node:test";
import { dayLimit } from "@/lib/shabbat/rules";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

// "יצירה ידנית עבור לקוח" מקצה לקצה מול PostgreSQL מקומי ייעודי (MANUALORDER_TEST_DATABASE_URL, מסד *_test בלבד) וספק
// תשלום מדומה: כל אמצעי תשלום בכל סוג (הזמנה, כרטיסייה, משמרת), הסדרת תשלום דחוי, ביטולים, החזרים, כפילויות והרשאות.
const testUrl = process.env.MANUALORDER_TEST_DATABASE_URL;
const SECRET = "manual-order-test-secret-0123456789";
const HOUR = 3_600_000;

/** יום שני בעוד שבועיים לפחות: עתידי מספיק לביטול עם החזר, ובתוך אופק ההתחלה של משמרת */
const monday = (() => {
  const d = new Date(Date.now() + 14 * 24 * HOUR);
  while (d.getUTCDay() !== 1 || dayLimit(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
})();

describe("יצירה ידנית עבור לקוח: מול PostgreSQL מקומי", { skip: !testUrl && "MANUALORDER_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let orders: typeof import("@/lib/admin/manual-order");
  let pay: typeof import("@/lib/payments/booking-payment");
  let debtPay: typeof import("@/lib/payments/debt-payment");
  let debts: typeof import("@/lib/finance/debts");
  let pkgAdmin: typeof import("@/lib/finance/package-admin");
  let life: typeof import("@/lib/shifts/lifecycle");
  let MockPaymentProvider: typeof import("@/lib/payments/testing/mock-provider").MockPaymentProvider;
  let PrismaMockStore: typeof import("@/lib/payments/mock-store").PrismaMockStore;
  let provider: InstanceType<typeof MockPaymentProvider>;
  const ids: Record<string, string> = {};
  let n = 0;
  let phoneSeq = 0;
  let slot = 8;
  const key = () => `ord-${Date.now()}-${n++}-abcdefgh`;
  const receipt = (method: string) => ({ paidOn: new Date().toISOString().slice(0, 10), reference: method === "BANK_TRANSFER" ? "TR-778899" : "", confirmReceived: true });

  async function wipe() {
    await prisma.debtSettlement.deleteMany({});
    await prisma.payment.updateMany({ data: { debtId: null } });
    await prisma.debt.deleteMany({});
    await prisma.paymentAnomaly.deleteMany({});
    await prisma.paymentAttempt.deleteMany({});
    await prisma.webhookEvent.deleteMany({});
    await prisma.refundReview.deleteMany({});
    await prisma.packageCancellationRequest.deleteMany({});
    await prisma.creditUsage.deleteMany({});
    await prisma.packageUsage.deleteMany({});
    await prisma.credit.deleteMany({});
    await prisma.refund.deleteMany({});
    await prisma.shiftChangeRequest.deleteMany({});
    await prisma.shiftCharge.deleteMany({});
    await prisma.shiftOccurrence.deleteMany({});
    await prisma.shift.deleteMany({});
    await prisma.cronRun.deleteMany({});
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
    ({ prisma } = (await import("@/lib/prisma")) as { prisma: PrismaClient });
    orders = await import("@/lib/admin/manual-order");
    pay = await import("@/lib/payments/booking-payment");
    debtPay = await import("@/lib/payments/debt-payment");
    debts = await import("@/lib/finance/debts");
    pkgAdmin = await import("@/lib/finance/package-admin");
    life = await import("@/lib/shifts/lifecycle");
    ({ MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider"));
    ({ PrismaMockStore } = await import("@/lib/payments/mock-store"));
    await (await import("@/lib/rooms-db")).ensureRooms();
  });

  beforeEach(async () => {
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "ord " } } });
    const data = { name: "בוקר", startMinutes: 420, endMinutes: 660, monthlyPriceAgorot: 48000, workshopMonthlyPriceAgorot: 96000, active: true, sortOrder: 1 };
    await prisma.shiftWindow.upsert({ where: { id: "MORNING" }, update: data, create: { id: "MORNING", ...data } });
    const mk = async (k: string, extra: Record<string, unknown> = {}) => {
      ids[k] = (await prisma.user.create({ data: { name: `ord ${k}`, email: `ord-${k}@test.local`, phone: `0508${String(1000000 + ++phoneSeq)}`, gender: "MALE", status: "APPROVED", adultDeclaredAt: new Date(), ...extra } as never })).id;
    };
    await mk("a");
    await mk("b");
    await mk("admin", { role: "ADMIN" });
    provider = new MockPaymentProvider(SECRET, new PrismaMockStore(prisma));
    slot = 8;
  });

  after(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "ord " } } });
    await prisma.$disconnect();
  });

  const paidAtProvider = async (paymentId: string) => provider.completeCheckout((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).providerPaymentId!, "success");
  const finalize = (paymentId: string) => pay.finalizePayment({ paymentId, provider });
  const payments = () => prisma.payment.findMany({ where: { status: "SUCCEEDED" } });
  const theDebt = async () => {
    const all = await prisma.debt.findMany({});
    assert.equal(all.length, 1, "חוב אחד בדיוק");
    return all[0];
  };
  const settleCash = (debtId: string, amountAgorot: number, method: "CASH" | "BANK_TRANSFER" = "CASH") =>
    debts.settleDebtExternal({ debtId, adminId: ids.admin, amountAgorot, method, reference: receipt(method).reference, confirmedExternalPayment: true, clientKey: key() });

  // ───────────── הזמנת חדר ─────────────

  const hold = () => {
    const start = new Date(`${monday}T${String(slot++).padStart(2, "0")}:00:00Z`);
    return pay.holdRoom({ userId: ids.a, roomKey: "ROOM3", startTime: start, endTime: new Date(start.getTime() + HOUR), source: "ADMIN" });
  };
  const listPrice = async (appointmentId: string) => (await pay.quoteHold({ appointmentId, userId: ids.a, useBalance: false })).cashAgorot;
  const settle = async (appointmentId: string, method: string, over: Record<string, unknown> = {}) =>
    pay.settleHoldByAdmin({ appointmentId, adminId: ids.admin, method, provider, pricing: { mode: "REGULAR" }, expectedFinalAgorot: over.expectedFinalAgorot ?? (await listPrice(appointmentId)), ...(method === "DEFERRED" ? {} : receipt(method)), ...over });
  const appt = (id: string) => prisma.appointment.findUniqueOrThrow({ where: { id } });
  const cancel = (appointmentId: string) => pay.cancelBooking({ appointmentId, requester: { id: ids.admin, role: "ADMIN" }, provider });

  test("הזמנה באשראי: לא מאושרת לפני אישור הסליקה, ואחריו תשלום אחד; ביטול מוקדם מחזיר", async () => {
    const h = await hold();
    const price = await listPrice(h.id);
    await pay.startBookingPayment({ appointmentId: h.id, userId: ids.a, provider, useBalance: false, adminPricing: { adminId: ids.admin, input: { mode: "REGULAR" }, expectedFinalAgorot: price } });
    assert.equal((await appt(h.id)).status, "PENDING_PAYMENT");
    const p = await prisma.payment.findFirstOrThrow({ where: { appointmentId: h.id } });
    await finalize(p.id);
    assert.equal((await appt(h.id)).status, "PENDING_PAYMENT", "בלי אישור מהספק אין אישור");
    await paidAtProvider(p.id);
    await finalize(p.id);
    await finalize(p.id);
    assert.equal((await appt(h.id)).status, "CONFIRMED");
    assert.equal((await payments()).length, 1);
    assert.equal((await cancel(h.id)).outcome, "REFUNDED");
    assert.equal(await prisma.refund.count({ where: { paymentId: p.id, status: "SUCCEEDED" } }), 1);
  });

  for (const method of ["CASH", "BANK_TRANSFER"] as const) {
    test(`הזמנה ב-${method}: מאושרת עם תשלום ידני אחד, חזרה על הפעולה אינה מכפילה, ביטול נרשם להחזר ידני`, async () => {
      const h = await hold();
      const price = await listPrice(h.id);
      const first = await settle(h.id, method);
      assert.equal((await settle(h.id, method, { expectedFinalAgorot: price })).outcome, "ALREADY_CONFIRMED");
      assert.equal(first.amountAgorot, price);
      assert.equal((await appt(h.id)).status, "CONFIRMED");
      const all = await payments();
      assert.equal(all.length, 1);
      assert.equal(all[0].provider, "manual");
      assert.equal(all[0].manualMethod, method);
      assert.equal(await prisma.debt.count(), 0);
      assert.equal((await cancel(h.id)).outcome, "CANCELLED_REFUND_PENDING");
      assert.equal(await prisma.refund.count({ where: { paymentId: all[0].id, status: "PENDING" } }), 1);
    });
  }

  test("אישור ידני ללא אישור קבלה, אסמכתה להעברה או מחיר תואם נדחה", async () => {
    const h = await hold();
    await assert.rejects(settle(h.id, "CASH", { confirmReceived: false }));
    await assert.rejects(settle(h.id, "BANK_TRANSFER", { reference: "" }));
    await assert.rejects(settle(h.id, "CASH", { expectedFinalAgorot: 1 }));
    await assert.rejects(settle(h.id, "CARD"));
    assert.equal((await appt(h.id)).status, "PENDING_PAYMENT");
    assert.equal((await payments()).length, 0);
  });

  test("הזמנה בתשלום דחוי: מאושרת מיד עם חוב; הסדרה מאוחרת במזומן בלי הזמנה או חיוב נוסף", async () => {
    const h = await hold();
    const price = await listPrice(h.id);
    await settle(h.id, "DEFERRED");
    await settle(h.id, "DEFERRED", { expectedFinalAgorot: price });
    assert.deepEqual([(await appt(h.id)).status, (await appt(h.id)).paymentStatus], ["CONFIRMED", "DEBT"]);
    const d = await theDebt();
    assert.equal(d.amountAgorot, price);
    assert.equal((await payments()).length, 0);
    await settleCash(d.id, price);
    assert.equal((await theDebt()).status, "PAID");
    await assert.rejects(settleCash(d.id, price));
    assert.equal((await payments()).length, 1);
    assert.equal(await prisma.appointment.count(), 1);
    assert.equal((await cancel(h.id)).outcome, "CANCELLED_REFUND_PENDING");
    assert.equal(await prisma.refund.count(), 1);
  });

  test("חוב של הזמנה באשראי: נסגר רק אחרי אישור הסליקה; אימות כפול אינו מכפיל; ביטול מחזיר", async () => {
    const h = await hold();
    await settle(h.id, "DEFERRED");
    const d = await theDebt();
    const a = await debtPay.startDebtCardPayment({ debtId: d.id, adminId: ids.admin, provider });
    const b = await debtPay.startDebtCardPayment({ debtId: d.id, adminId: ids.admin, provider });
    assert.equal(a.paymentId, b.paymentId);
    await assert.rejects(settleCash(d.id, d.amountAgorot), "קישור פתוח חוסם הסדרה ידנית");
    await finalize(a.paymentId);
    assert.equal((await theDebt()).status, "OPEN");
    await paidAtProvider(a.paymentId);
    assert.equal((await finalize(a.paymentId)).outcome, "DEBT_SETTLED");
    assert.equal((await finalize(a.paymentId)).outcome, "ALREADY_SETTLED");
    assert.equal((await theDebt()).status, "PAID");
    assert.equal((await payments()).length, 1);
    assert.equal(await prisma.debtSettlement.count(), 1);
    assert.equal((await cancel(h.id)).outcome, "REFUNDED");
  });

  test("קישור חוב שבוטל ושולם בכל זאת: הכסף מוחזר והחוב לא נספר פעמיים", async () => {
    const h = await hold();
    await settle(h.id, "DEFERRED");
    const d = await theDebt();
    const link = await debtPay.startDebtCardPayment({ debtId: d.id, adminId: ids.admin, provider });
    const providerId = (await prisma.payment.findUniqueOrThrow({ where: { id: link.paymentId } })).providerPaymentId!;
    assert.equal((await debtPay.cancelDebtCardPayment({ debtId: d.id, provider })).cancelled, true);
    await settleCash(d.id, d.amountAgorot);
    const paid = await provider.completeCheckout(providerId, "success").then(() => true, () => false);
    if (paid) {
      await finalize(link.paymentId);
      assert.equal(await prisma.refund.count({ where: { paymentId: link.paymentId } }), 1);
    }
    assert.equal(await prisma.debtSettlement.count(), 1);
    assert.equal((await theDebt()).paidAgorot, d.amountAgorot);
  });

  test("ניצול יתרת שעות בהזמנת חדר: בלי תשלום ובלי חוב, וביטול מחזיר את הדקות", async () => {
    await buyPackage("CASH");
    const before = (await prisma.hoursPackage.findFirstOrThrow({})).minutesRemaining;
    const h = await hold();
    await pay.confirmBookingFromBalance({ appointmentId: h.id, userId: ids.a, provider });
    assert.equal((await appt(h.id)).status, "CONFIRMED");
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({})).minutesRemaining, before - 60);
    assert.equal(await prisma.debt.count(), 0);
    await cancel(h.id);
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({})).minutesRemaining, before);
  });

  // ───────────── כרטיסייה ─────────────

  const create = (body: Record<string, unknown>, adminId = ids.admin) => orders.createManualOrder({ userId: ids.a, clientKey: key(), ...body }, { adminId, provider });

  async function buyPackage(method: string, over: Record<string, unknown> = {}) {
    const quote = await orders.quoteManualOrder({ kind: "PACKAGE", userId: ids.a, hours: 5 }, provider);
    return create({ kind: "PACKAGE", hours: 5, method, expectedAgorot: quote.listAgorot, ...(method === "CASH" || method === "BANK_TRANSFER" ? receipt(method) : {}), ...over });
  }

  const cancelPackage = async (packageId: string) => {
    const quote = await pkgAdmin.quotePackageRefund({ packageId });
    return pkgAdmin.cancelPackageWithRefund({ packageId, adminId: ids.admin, refundAgorot: quote.suggestedRefundAgorot, reason: "בדיקה", clientKey: key() });
  };

  test("כרטיסייה באשראי: נוצרת רק אחרי אישור הסליקה, פעם אחת", async () => {
    const r = await buyPackage("CARD");
    assert.equal(r.status, "AWAITING_PAYMENT");
    const paymentId = (r as { paymentId: string }).paymentId;
    await finalize(paymentId);
    assert.equal(await prisma.hoursPackage.count(), 0);
    await paidAtProvider(paymentId);
    await finalize(paymentId);
    await finalize(paymentId);
    assert.equal(await prisma.hoursPackage.count(), 1);
    assert.equal((await payments()).length, 1);
    await cancelPackage((await prisma.hoursPackage.findFirstOrThrow({})).id);
    assert.equal(await prisma.refund.count({ where: { paymentId } }), 1);
  });

  for (const method of ["CASH", "BANK_TRANSFER"] as const) {
    test(`כרטיסייה ב-${method}: מופעלת עם תשלום ידני אחד; אותו מפתח אינו יוצר שנייה; ביטול נרשם להחזר`, async () => {
      const clientKey = key();
      await buyPackage(method, { clientKey });
      await buyPackage(method, { clientKey });
      assert.equal(await prisma.hoursPackage.count(), 1);
      const all = await payments();
      assert.equal(all.length, 1);
      assert.equal(all[0].manualMethod, method);
      await cancelPackage((await prisma.hoursPackage.findFirstOrThrow({})).id);
      assert.equal(await prisma.refund.count({ where: { paymentId: all[0].id, status: "PENDING" } }), 1);
    });
  }

  test("כרטיסייה בתשלום דחוי: פעילה מיד עם חוב; הסדרה בהעברה; אין כרטיסייה או חיוב נוסף", async () => {
    const clientKey = key();
    await buyPackage("DEFERRED", { clientKey });
    await buyPackage("DEFERRED", { clientKey });
    assert.equal(await prisma.hoursPackage.count(), 1);
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({})).minutesRemaining, 300);
    assert.equal((await payments()).length, 0);
    const d = await theDebt();
    assert.ok(d.packageId);
    await settleCash(d.id, d.amountAgorot, "BANK_TRANSFER");
    assert.equal((await theDebt()).status, "PAID");
    assert.equal((await payments()).length, 1);
    assert.equal(await prisma.hoursPackage.count(), 1);
  });

  test("כרטיסייה בתשלום דחוי: הסדרה באשראי, וביטול כרטיסייה שלא שולמה סוגר את החוב בלי החזר", async () => {
    await buyPackage("DEFERRED");
    const d = await theDebt();
    const link = await debtPay.startDebtCardPayment({ debtId: d.id, adminId: ids.admin, provider });
    await paidAtProvider(link.paymentId);
    assert.equal((await finalize(link.paymentId)).outcome, "DEBT_SETTLED");
    assert.equal(await prisma.hoursPackage.count(), 1);

    await wipe();
    await buyPackage("DEFERRED");
    const open = await theDebt();
    await cancelPackage(open.packageId!);
    assert.equal((await theDebt()).status, "WAIVED");
    assert.equal(await prisma.refund.count(), 0);
  });

  test("כרטיסייה: מחיר מנהל (הנחה) נרשם, ומחיר שאינו תואם נדחה", async () => {
    const list = (await orders.quoteManualOrder({ kind: "PACKAGE", userId: ids.a, hours: 5 }, provider)).listAgorot;
    await assert.rejects(buyPackage("CASH", { expectedAgorot: list - 1 }));
    await buyPackage("CASH", { pricing: { mode: "PERCENT", percent: 10 }, expectedAgorot: list - Math.round(list / 10) });
    assert.equal((await payments())[0].amountAgorot, list - Math.round(list / 10));
  });

  // ───────────── כרטיסייה מותאמת אישית ─────────────

  const custom = (hours: unknown, priceAgorot: unknown, method: string, over: Record<string, unknown> = {}) =>
    create({ kind: "PACKAGE", custom: true, hours, priceAgorot, method, expectedAgorot: priceAgorot, ...(method === "CASH" || method === "BANK_TRANSFER" ? receipt(method) : {}), ...over });
  const thePackage = () => prisma.hoursPackage.findFirstOrThrow({});

  for (const method of ["CARD", "CASH", "BANK_TRANSFER", "DEFERRED"]) {
    test(`מותאמת אישית ב-${method}: כרטיסייה אחת בשעות ובמחיר שנקבעו, גם בבקשה חוזרת`, async () => {
      const clientKey = key();
      const first = await custom(7, 33300, method, { clientKey });
      const again = await custom(7, 33300, method, { clientKey });
      if (method === "CARD") {
        const { paymentId } = first as { paymentId: string };
        assert.equal((again as { paymentId: string }).paymentId, paymentId);
        await paidAtProvider(paymentId);
        await finalize(paymentId);
        await finalize(paymentId);
      }
      assert.equal(await prisma.hoursPackage.count(), 1);
      const pkg = await thePackage();
      assert.deepEqual([pkg.hours, pkg.minutesRemaining, pkg.pricePaidAgorot], [7, 420, 33300]);
      assert.equal(await prisma.debt.count(), method === "DEFERRED" ? 1 : 0);
      assert.equal((await payments()).length, method === "DEFERRED" ? 0 : 1);
    });
  }

  test("מותאמת אישית יקרה מהמחירון: ההחזר יחסי למה ששולם, ולא לפי מחיר שעה זול יותר", async () => {
    await custom(5, 100000, "CASH");
    const pkg = await thePackage();
    assert.equal(pkg.regularHourlyAgorotAtPurchase, 20000);
    await prisma.hoursPackage.update({ where: { id: pkg.id }, data: { minutesRemaining: 60 } });
    assert.equal((await pkgAdmin.quotePackageRefund({ packageId: pkg.id })).suggestedRefundAgorot, 20000);
  });

  test("מתנה: בלי תשלום ובלי חוב, פעם אחת, מנוצלת בהזמנה, ומתבטלת בלי החזר", async () => {
    const clientKey = key();
    await custom(3, 0, "GIFT", { clientKey });
    await custom(3, 0, "GIFT", { clientKey });
    assert.equal(await prisma.hoursPackage.count(), 1);
    assert.equal(await prisma.payment.count(), 0);
    assert.equal(await prisma.debt.count(), 0);
    const h = await hold();
    await pay.confirmBookingFromBalance({ appointmentId: h.id, userId: ids.a, provider });
    assert.equal((await thePackage()).minutesRemaining, 120);
    await cancel(h.id);
    assert.equal((await thePackage()).minutesRemaining, 180);
    const history = await (await import("@/lib/payments/views")).getPaymentHistory(ids.a);
    assert.equal(history.filter((e) => e.kind === "PACKAGE_PURCHASE" && e.amountAgorot === 0 && e.hours === 3).length, 1);
    const r = await cancelPackage((await thePackage()).id);
    assert.equal(r.refundAgorot, 0);
    assert.ok((await thePackage()).cancelledAt);
    assert.equal(await prisma.refund.count(), 0);
  });

  test("מותאמת אישית: ערכים לא תקינים, אמצעי לא מתאים, מחיר שונה ומי שאינו מנהל נדחים בשרת", async () => {
    for (const hours of [0, -1, 1.5, 501, "5", null]) await assert.rejects(custom(hours, 1000, "CASH"), `שעות ${hours}`);
    for (const price of [-100, 1, 99, 100.5, 10_000_001, "1000", null]) await assert.rejects(custom(5, price, "CASH"), `מחיר ${price}`);
    await assert.rejects(custom(5, 0, "CASH"), "מתנה אינה תשלום");
    await assert.rejects(custom(5, 1000, "GIFT"), "אין מתנה בתשלום");
    await assert.rejects(custom(5, 1000, "CASH", { expectedAgorot: 999 }));
    await assert.rejects(custom(5, 1000, "CASH", { pricing: { mode: "PERCENT", percent: 10 } }));
    await assert.rejects(create({ kind: "PACKAGE", hours: 7, method: "CASH", expectedAgorot: 1000, priceAgorot: 1000, ...receipt("CASH") }), "בלי custom רק מהמחירון");
    for (const method of ["CASH", "GIFT", "CARD"]) await assert.rejects(create({ kind: "PACKAGE", custom: true, hours: 5, priceAgorot: method === "GIFT" ? 0 : 1000, expectedAgorot: method === "GIFT" ? 0 : 1000, method, ...receipt("CASH") }, ids.b));
    assert.equal(await prisma.hoursPackage.count(), 0);
    assert.equal(await prisma.payment.count(), 0);
  });

  test("מותאמת אישית פתוחה באשראי אינה מוגשת ללקוח כאילו היא כרטיסיית המחירון", async () => {
    await custom(5, 99900, "CARD");
    const { startPackagePurchase } = await import("@/lib/payments/packages");
    await assert.rejects(startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider }));
    assert.equal(await prisma.payment.count(), 1);
  });

  // ───────────── משמרת ─────────────

  const shiftBody = () => ({ kind: "SHIFT", roomKey: "ROOM3", windowId: "MORNING", startDate: monday });
  async function buyShift(method: string, over: Record<string, unknown> = {}) {
    const quote = await orders.quoteManualOrder({ ...shiftBody(), userId: ids.a }, provider);
    return create({ ...shiftBody(), method, expectedAgorot: quote.listAgorot, ...(method === "CASH" || method === "BANK_TRANSFER" ? receipt(method) : {}), ...over });
  }
  const theShift = () => prisma.shift.findFirstOrThrow({ include: { occurrences: true, charges: true } });
  async function cancelShift() {
    const s = await theShift();
    const request = await life.createShiftRequest({ userId: ids.a, shiftId: s.id, kind: "CANCEL" });
    await life.decideShiftRequest({ requestId: request.id, adminId: ids.admin, decision: "APPROVE", effectiveFrom: monday, refundCharged: true, provider });
  }
  const refunded = async () => (await prisma.refund.aggregate({ _sum: { amountAgorot: true } }))._sum.amountAgorot ?? 0;

  test("משמרת באשראי: מופעלת רק אחרי אישור הסליקה; ביטול מחזיר את הסכום", async () => {
    const r = await buyShift("CARD");
    const paymentId = (r as { paymentId: string }).paymentId;
    await finalize(paymentId);
    assert.equal((await theShift()).status, "PENDING");
    await paidAtProvider(paymentId);
    await finalize(paymentId);
    await finalize(paymentId);
    assert.equal((await theShift()).status, "ACTIVE");
    assert.equal((await payments()).length, 1);
    await cancelShift();
    assert.equal(await refunded(), r.amountAgorot);
  });

  for (const method of ["CASH", "BANK_TRANSFER"] as const) {
    test(`משמרת ב-${method}: פעילה עם 12 מפגשים ותשלום ידני אחד; אותו מפתח אינו יוצר שנייה; ביטול נרשם להחזר`, async () => {
      const clientKey = key();
      const r = await buyShift(method, { clientKey });
      await create({ ...shiftBody(), method, clientKey, expectedAgorot: r.amountAgorot, ...receipt(method) }).catch(() => {});
      assert.equal(await prisma.shift.count(), 1);
      const s = await theShift();
      assert.equal(s.status, "ACTIVE");
      assert.equal(s.occurrences.filter((o) => o.status === "SCHEDULED").length, 12);
      assert.ok(s.charges.every((c) => c.status === "PAID"));
      assert.equal((await payments()).length, 1);
      await cancelShift();
      assert.equal(await refunded(), r.amountAgorot);
      assert.equal(await prisma.refund.count({ where: { status: "PENDING" } }), await prisma.refund.count());
    });
  }

  test("משמרת בתשלום דחוי: פעילה עם חוב; הסדרה במזומן מסמנת את הפריסה כשולמה; ביטול אחרי הסדרה נרשם להחזר", async () => {
    const r = await buyShift("DEFERRED");
    assert.equal((await theShift()).status, "ACTIVE");
    assert.equal((await payments()).length, 0);
    const d = await theDebt();
    assert.equal(d.amountAgorot, r.amountAgorot);
    await settleCash(d.id, d.amountAgorot);
    assert.ok((await theShift()).charges.every((c) => c.status === "PAID"));
    assert.equal(await prisma.shift.count(), 1);
    await cancelShift();
    assert.equal(await refunded(), r.amountAgorot);
  });

  test("משמרת בתשלום דחוי: הסדרה באשראי; וביטול לפני הסדרה סוגר את החוב בלי החזר", async () => {
    await buyShift("DEFERRED");
    const d = await theDebt();
    const link = await debtPay.startDebtCardPayment({ debtId: d.id, adminId: ids.admin, provider });
    await paidAtProvider(link.paymentId);
    assert.equal((await finalize(link.paymentId)).outcome, "DEBT_SETTLED");
    assert.ok((await theShift()).charges.every((c) => c.status === "PAID"));

    await wipe();
    await buyShift("DEFERRED");
    await cancelShift();
    assert.equal((await theDebt()).status, "WAIVED");
    assert.equal(await prisma.refund.count(), 0);
  });

  // ───────────── הרשאות ─────────────

  test("רק מנהל: לקוח אינו יכול ליצור, לאשר תשלום, לדחות תשלום או לפתוח קישור לחוב", async () => {
    for (const method of ["CARD", "CASH", "BANK_TRANSFER", "DEFERRED"]) {
      await assert.rejects(create({ kind: "PACKAGE", hours: 5, method, expectedAgorot: 1, ...receipt("BANK_TRANSFER") }, ids.a));
      await assert.rejects(create({ ...shiftBody(), method, expectedAgorot: 1, ...receipt("BANK_TRANSFER") }, ids.a));
    }
    const h = await hold();
    for (const method of ["CASH", "BANK_TRANSFER", "DEFERRED"]) await assert.rejects(settle(h.id, method, { adminId: ids.a }));
    await settle(h.id, "DEFERRED");
    const d = await theDebt();
    await assert.rejects(debtPay.startDebtCardPayment({ debtId: d.id, adminId: ids.a, provider }));
    assert.equal(await prisma.hoursPackage.count(), 0);
    assert.equal(await prisma.shift.count(), 0);
    assert.equal((await payments()).length, 0);
  });

  test("ניהול כספי כבוי: אין תשלום ידני או דחוי", async () => {
    process.env.FINANCE_ADMIN_ENABLED = "false";
    try {
      await assert.rejects(buyPackage("CASH"));
      await assert.rejects(buyPackage("DEFERRED"));
      await assert.rejects(buyShift("DEFERRED"));
    } finally {
      process.env.FINANCE_ADMIN_ENABLED = "true";
    }
  });
});
