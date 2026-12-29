import { after, before, beforeEach, describe, test } from "node:test";
import { dayLimit } from "@/lib/shabbat/rules";
import assert from "node:assert/strict";
import type { PrismaClient, RoomKey } from "@/generated/prisma/client";

// בדיקות מדיניות ההזמנות והכרטיסיות מול PostgreSQL מקומי ייעודי (POLICY_TEST_DATABASE_URL, מסד *_test בלבד):
// ביטול 24 שעות בדיוק / פחות, ביטול הזמנה שלא שולמה, אי הגעה, חריגה, ביטול ביוזמת הקפסולה, העברת חדר,
// והפעולות על כרטיסיות (הארכה, העברה, רכישה ידנית, מחשבון החזר, החזר ידני).
const testUrl = process.env.POLICY_TEST_DATABASE_URL;
const SECRET = "policy-test-secret-0123456789abcd";
const HOUR = 3600_000;
const DAY = 24 * HOUR;

function assertLocalTestDatabase(url: string) {
  const parsed = new URL(url);
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  if (!local || !parsed.pathname.replace(/^\//, "").endsWith("_test")) throw new Error("POLICY_TEST_DATABASE_URL חייב להצביע על מסד מקומי ששמו מסתיים ב-_test");
}

describe("מדיניות הזמנות וכרטיסיות: מול PostgreSQL מקומי", { skip: !testUrl && "POLICY_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let charges: typeof import("@/lib/finance/booking-charges");
  let cards: typeof import("@/lib/finance/package-admin");
  let payBooking: typeof import("@/lib/payments/booking-payment");
  let booking: typeof import("@/lib/booking");
  let rooms: typeof import("@/lib/rooms-db");
  let legal: typeof import("@/lib/legal");
  let cronLock: typeof import("@/lib/cron-lock");
  let stale: typeof import("@/lib/payments/stale-pending");
  let pkgs: typeof import("@/lib/payments/packages");
  let MockPaymentProvider: typeof import("@/lib/payments/testing/mock-provider").MockPaymentProvider;
  let PrismaMockStore: typeof import("@/lib/payments/mock-store").PrismaMockStore;
  let provider: InstanceType<typeof MockPaymentProvider>;
  const ids: Record<string, string> = {};
  let n = 0;
  const key = () => `pk-${Date.now()}-${n++}-abcdefgh`;

  async function wipe() {
    await prisma.legalAcceptance.deleteMany({});
    await prisma.legalDocumentVersion.deleteMany({});
    await prisma.cronRun.deleteMany({});
    await prisma.manualRefundRecord.deleteMany({});
    await prisma.packageAdjustment.deleteMany({});
    await prisma.debtSettlement.deleteMany({});
    await prisma.debt.deleteMany({});
    await prisma.creditUsage.deleteMany({});
    await prisma.packageUsage.deleteMany({});
    await prisma.credit.deleteMany({});
    await prisma.packageCancellationRequest.deleteMany({});
    await prisma.refund.deleteMany({});
    await prisma.paymentAttempt.deleteMany({});
    await prisma.hoursPackage.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.appointment.deleteMany({});
    await prisma.mockProviderRecord.deleteMany({});
  }

  before(async () => {
    assertLocalTestDatabase(testUrl!);
    process.env.DATABASE_URL = testUrl;
    process.env.POLICY_AUTO_DEBTS_ENABLED = "true";
    ({ prisma } = (await import("@/lib/prisma")) as { prisma: PrismaClient });
    charges = await import("@/lib/finance/booking-charges");
    cards = await import("@/lib/finance/package-admin");
    payBooking = await import("@/lib/payments/booking-payment");
    booking = await import("@/lib/booking");
    rooms = await import("@/lib/rooms-db");
    legal = await import("@/lib/legal");
    cronLock = await import("@/lib/cron-lock");
    stale = await import("@/lib/payments/stale-pending");
    pkgs = await import("@/lib/payments/packages");
    ({ MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider"));
    ({ PrismaMockStore } = await import("@/lib/payments/mock-store"));
    await rooms.ensureRooms();
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "pol " } } });
    // תעריף ידוע לבדיקות: 75 ש"ח לשעה, כרטיסיית 5 שעות ב-300 ש"ח
    await prisma.regularPricing.update({ where: { id: "default" }, data: { hourlyAgorot: 7500 } });
    await prisma.packageCatalogItem.update({ where: { id: "regular-5" }, data: { priceAgorot: 30000 } });
  });

  beforeEach(async () => {
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "pol " } } });
    provider = new MockPaymentProvider(SECRET, new PrismaMockStore(prisma));
    const mk = async (k: string, extra: Record<string, unknown> = {}) => {
      ids[k] = (await prisma.user.create({ data: { name: `pol ${k}`, email: `pol-${k}@test.local`, gender: "MALE", status: "APPROVED", trialDiscountUsedAt: new Date("2020-01-01"), adultDeclaredAt: new Date("2020-01-01"), ...extra } as never })).id;
    };
    await mk("a");
    await mk("b");
    await mk("admin", { role: "ADMIN" });
  });

  after(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "pol " } } });
    await prisma.$disconnect();
  });

  let slotN = 0;
  /** שעה עגולה בעתיד הרחוק (יום חול), ייחודית לכל קריאה */
  function slot(daysAhead = 10) {
    const k = slotN++;
    const d = new Date(Date.UTC(2041, 0, 1 + daysAhead + Math.floor(k / 8)));
    while (d.getUTCDay() === 6 || dayLimit(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1);
    const startTime = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 7 + (k % 8)));
    return { startTime, endTime: new Date(startTime.getTime() + HOUR) };
  }
  async function confirmedUnpaid(userId: string, roomKey: RoomKey = "ROOM3", s = slot(), agreed: number | null = roomKey === "ROOM1_2" ? 15000 : 7500) {
    const room = await prisma.room.findUniqueOrThrow({ where: { key: roomKey } });
    return prisma.appointment.create({ data: { userId, roomId: room.id, ...s, status: "CONFIRMED", source: "ADMIN", agreedListPriceAgorot: agreed, agreedPriceAgorot: agreed } });
  }
  async function activePackage(userId: string, opts: { hours?: number; price?: number; minutesRemaining?: number; expiresAt?: Date; paid?: boolean; providerName?: string } = {}) {
    const hours = opts.hours ?? 5;
    const payment = opts.paid === false ? null : await prisma.payment.create({
      data: { userId, purpose: "PACKAGE", amountAgorot: opts.price ?? 30000, status: "SUCCEEDED", environment: "SANDBOX", provider: opts.providerName ?? provider.name, providerPaymentId: `pp-${key()}`, idempotencyKey: key(), packageHours: hours, paidAt: new Date() },
    });
    return prisma.hoursPackage.create({
      data: { userId, hours, pricePaidAgorot: opts.price ?? 30000, minutesTotal: hours * 60, minutesRemaining: opts.minutesRemaining ?? hours * 60, expiresAt: opts.expiresAt ?? new Date("2050-01-01T00:00:00Z"), paymentId: payment?.id },
    });
  }
  async function balanceBooking(userId: string, s = slot(), roomKey: RoomKey = "ROOM4") {
    const hold = await payBooking.holdRoom({ userId, roomKey, ...s, source: "ADMIN" });
    await payBooking.confirmBookingFromBalance({ appointmentId: hold.id, userId, provider });
    return prisma.appointment.findUniqueOrThrow({ where: { id: hold.id } });
  }

  // ───────────── ביטולים ─────────────

  test("ביטול בדיוק 24 שעות לפני ההזמנה נחשב מוקדם (השעות חוזרות); דקה אחר כך — מאוחר, בלי החזר ובלי חוב כפול", async () => {
    await activePackage(ids.a);
    const early = await balanceBooking(ids.a);
    const r1 = await payBooking.cancelBooking({ appointmentId: early.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(early.startTime.getTime() - 24 * HOUR) });
    assert.equal(r1.outcome, "MINUTES_RESTORED");
    assert.equal(r1.minutesRestored, 60);

    const late = await balanceBooking(ids.a);
    const r2 = await payBooking.cancelBooking({ appointmentId: late.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(late.startTime.getTime() - 24 * HOUR + 60_000) });
    assert.equal(r2.outcome, "CANCELLED_NO_REFUND");
    // ההזמנה נוצלה מהיתרה: אין חוב נוסף (אין חיוב כפול)
    assert.equal(await prisma.debt.count({ where: { sourceAppointmentId: late.id } }), 0);
    const pkg = await prisma.hoursPackage.findFirstOrThrow({ where: { userId: ids.a } });
    assert.equal(pkg.minutesRemaining, 300 - 60);
  });

  test("ביטול מאוחר של הזמנה מאושרת שלא שולמה יוצר חוב במחיר המלא, פעם אחת; ביטול מוקדם — ללא חוב", async () => {
    const late = await confirmedUnpaid(ids.a);
    const r = await payBooking.cancelBooking({ appointmentId: late.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(late.startTime.getTime() - 3 * HOUR) });
    assert.equal(r.outcome, "CANCELLED_LATE_DEBT");
    assert.equal(r.lateCancelDebtAgorot, 7500);
    const again = await payBooking.cancelBooking({ appointmentId: late.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(late.startTime.getTime() - 2 * HOUR) });
    assert.equal(again.outcome, "ALREADY_CANCELLED");
    const debts = await prisma.debt.findMany({ where: { sourceAppointmentId: late.id } });
    assert.equal(debts.length, 1);
    assert.equal(debts[0].kind, "LATE_CANCEL");
    assert.equal(debts[0].status, "OPEN");

    const early = await confirmedUnpaid(ids.a);
    const e = await payBooking.cancelBooking({ appointmentId: early.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(early.startTime.getTime() - 30 * HOUR) });
    assert.equal(e.outcome, "CANCELLED_NO_PAYMENT");
    assert.equal(await prisma.debt.count({ where: { sourceAppointmentId: early.id } }), 0);
  });

  test("ביטול מאוחר של הזמנה שכבר יש לה חוב הזמנה פתוח אינו יוצר חוב נוסף; גם מסלול הביטול הישן אוכף את המדיניות", async () => {
    const withDebt = await confirmedUnpaid(ids.a);
    await prisma.debt.create({ data: { userId: ids.a, appointmentId: withDebt.id, amountAgorot: 7500, createdById: ids.admin } });
    const r = await payBooking.cancelBooking({ appointmentId: withDebt.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(withDebt.startTime.getTime() - HOUR) });
    assert.equal(r.outcome, "CANCELLED_NO_PAYMENT");
    assert.equal(await prisma.debt.count({ where: { OR: [{ appointmentId: withDebt.id }, { sourceAppointmentId: withDebt.id }] } }), 1);

    // מסלול הביטול הישן (DELETE /api/appointments/:id): ההזמנה מתחילה בעוד פחות מ-24 שעות
    const room = await prisma.room.findUniqueOrThrow({ where: { key: "ROOM3" } });
    const soon = new Date(Math.ceil((Date.now() + 5 * HOUR) / HOUR) * HOUR);
    const legacy = await prisma.appointment.create({ data: { userId: ids.b, roomId: room.id, startTime: soon, endTime: new Date(soon.getTime() + HOUR), status: "CONFIRMED", source: "ADMIN", agreedPriceAgorot: 7500 } });
    await booking.cancelAppointment(legacy.id, { id: ids.b, role: "CLIENT" });
    const d = await prisma.debt.findMany({ where: { sourceAppointmentId: legacy.id } });
    assert.equal(d.length, 1);
    assert.equal(d[0].amountAgorot, 7500);
  });

  // ───────────── אי הגעה וחריגה ─────────────

  test("אי הגעה: הזמנה שלא שולמה מקבלת חוב מלא פעם אחת; הזמנה מיתרה — בלי חוב ובלי ניכוי נוסף; לא לפני ההתחלה", async () => {
    const unpaid = await confirmedUnpaid(ids.a);
    await assert.rejects(charges.recordNoShow({ appointmentId: unpaid.id, adminId: ids.admin, now: new Date(unpaid.startTime.getTime() - HOUR) }), /לפני תחילת/);
    const after = new Date(unpaid.endTime.getTime() + HOUR);
    await assert.rejects(charges.recordNoShow({ appointmentId: unpaid.id, adminId: ids.admin, now: after }), /לאשר במפורש/);
    const r1 = await charges.recordNoShow({ appointmentId: unpaid.id, adminId: ids.admin, confirm: true, expectedAmountAgorot: 7500, now: after });
    assert.equal(r1.chargedAgorot, 7500);
    const r2 = await charges.recordNoShow({ appointmentId: unpaid.id, adminId: ids.admin, now: after });
    assert.equal(r2.replayed, true);
    assert.equal(await prisma.debt.count({ where: { sourceAppointmentId: unpaid.id } }), 1);
    // אחרי אי הגעה אין חריגה
    await assert.rejects(charges.recordOverrun({ appointmentId: unpaid.id, adminId: ids.admin, minutes: 15, charge: false, reason: "בדיקה", now: after }), /אי הגעה/);

    await activePackage(ids.b);
    const fromBalance = await balanceBooking(ids.b);
    const before = (await prisma.hoursPackage.findFirstOrThrow({ where: { userId: ids.b } })).minutesRemaining;
    const r3 = await charges.recordNoShow({ appointmentId: fromBalance.id, adminId: ids.admin, now: new Date(fromBalance.endTime.getTime() + HOUR) });
    assert.equal(r3.chargedAgorot, 0);
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({ where: { userId: ids.b } })).minutesRemaining, before);
    assert.equal(await prisma.debt.count({ where: { userId: ids.b } }), 0);
  });

  test("חריגה: חיוב יחסי לפי תעריף החדר רק אחרי הצגת הסכום ואישור מפורש; קפסולה 1+2 בתעריף כפול; פעם אחת להזמנה", async () => {
    const appt = await confirmedUnpaid(ids.a);
    const now = new Date(appt.endTime.getTime() + HOUR);
    const quote = await charges.quoteOverrun({ appointmentId: appt.id, minutes: 20 });
    assert.equal(quote.amountAgorot, 2500); // 20 דק' × 75 ש"ח לשעה
    await assert.rejects(charges.recordOverrun({ appointmentId: appt.id, adminId: ids.admin, minutes: 20, charge: true, reason: "חריגה", now }), /לאשר במפורש/);
    await assert.rejects(charges.recordOverrun({ appointmentId: appt.id, adminId: ids.admin, minutes: 20, charge: true, confirm: true, expectedAmountAgorot: 2000, reason: "חריגה", now }), /השתנה/);
    const res = await charges.recordOverrun({ appointmentId: appt.id, adminId: ids.admin, minutes: 20, charge: true, confirm: true, expectedAmountAgorot: 2500, reason: "חריגה", now });
    assert.equal(res.chargedAgorot, 2500);
    await assert.rejects(charges.recordOverrun({ appointmentId: appt.id, adminId: ids.admin, minutes: 5, charge: true, confirm: true, expectedAmountAgorot: 625, reason: "שוב", now }), /כבר קיים תיעוד/);
    const debt = await prisma.debt.findFirstOrThrow({ where: { sourceAppointmentId: appt.id, kind: "OVERRUN" } });
    assert.equal(debt.amountAgorot, 2500);

    const combo = await confirmedUnpaid(ids.a, "ROOM1_2");
    assert.equal((await charges.quoteOverrun({ appointmentId: combo.id, minutes: 30 })).amountAgorot, 7500);
  });

  test("ביטול ביוזמת הקפסולה פחות מ-24 שעות לפני: השעות חוזרות במלואן, ההזמנה מסומנת ומתועדת", async () => {
    await activePackage(ids.a);
    const appt = await balanceBooking(ids.a);
    const r = await charges.cancelByCapsule({ appointmentId: appt.id, adminId: ids.admin, provider, reason: "תקלה במזגן", now: new Date(appt.startTime.getTime() - HOUR) });
    assert.equal(r.outcome, "MINUTES_RESTORED");
    assert.equal(r.minutesRestored, 60);
    const after = await prisma.appointment.findUniqueOrThrow({ where: { id: appt.id } });
    assert.equal(after.cancelledByCapsule, true);
    assert.equal(after.cancelledById, ids.admin);
    await assert.rejects(charges.cancelByCapsule({ appointmentId: appt.id, adminId: ids.admin, provider, reason: "שוב" }), /כבר בוטלה/);
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({ where: { userId: ids.a } })).minutesRemaining, 300);
  });

  test("העברת חדר: רק לחדר פנוי באותה קטגוריית מחיר; התנגשות נחסמת; מפגש מסוג אחר/חדר בתעריף שונה נדחים", async () => {
    const s = slot();
    const appt = await confirmedUnpaid(ids.a, "ROOM3", s);
    await assert.rejects(charges.transferAppointmentRoom({ appointmentId: appt.id, adminId: ids.admin, toRoomKey: "ROOM1_2", reason: "תיאום" }), /קטגוריית מחיר/);
    await assert.rejects(charges.transferAppointmentRoom({ appointmentId: appt.id, adminId: ids.admin, toRoomKey: "WORKSHOP", reason: "תיאום" }), /קטגוריית מחיר/);
    await confirmedUnpaid(ids.b, "ROOM4", s); // ROOM4 תפוס באותו מועד
    await assert.rejects(charges.transferAppointmentRoom({ appointmentId: appt.id, adminId: ids.admin, toRoomKey: "ROOM4", reason: "תיאום" }), /תפוס/);
    await confirmedUnpaid(ids.b, "ROOM1_2", s); // ROOM1_2 חוסם גם את ROOM2
    await assert.rejects(charges.transferAppointmentRoom({ appointmentId: appt.id, adminId: ids.admin, toRoomKey: "ROOM2", reason: "תיאום" }), /תפוס/);
    await prisma.appointment.updateMany({ where: { userId: ids.b }, data: { status: "CANCELLED" } });
    const res = await charges.transferAppointmentRoom({ appointmentId: appt.id, adminId: ids.admin, toRoomKey: "ROOM4", reason: "תיאום עם הלקוח" });
    assert.equal(res.toRoomKey, "ROOM4");
    const moved = await prisma.appointment.findUniqueOrThrow({ where: { id: appt.id }, include: { room: true } });
    assert.equal(moved.room.key, "ROOM4");
  });

  // ───────────── כרטיסיות ─────────────

  test("הארכת תוקף כרטיסייה: תאריך חדש מאוחר יותר בלבד, סיבה חובה, היסטוריה נשמרת", async () => {
    const pkg = await activePackage(ids.a, { expiresAt: new Date(Date.now() + 10 * DAY) });
    const newExpiry = new Date(Date.now() + 100 * DAY);
    await assert.rejects(cards.extendPackageExpiry({ packageId: pkg.id, adminId: ids.admin, newExpiresAt: newExpiry.toISOString(), reason: "" }), /סיבה/);
    await assert.rejects(cards.extendPackageExpiry({ packageId: pkg.id, adminId: ids.admin, newExpiresAt: new Date(Date.now() + DAY).toISOString(), reason: "מילואים" }), /מאוחר/);
    await cards.extendPackageExpiry({ packageId: pkg.id, adminId: ids.admin, newExpiresAt: newExpiry.toISOString(), reason: "מילואים" });
    const after = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    assert.equal(after.expiresAt.getTime(), newExpiry.getTime());
    const hist = await prisma.packageAdjustment.findMany({ where: { packageId: pkg.id } });
    assert.equal(hist.length, 1);
    assert.equal(hist[0].kind, "EXTEND");
    assert.equal(hist[0].adminId, ids.admin);
    assert.equal(hist[0].reason, "מילואים");
    assert.equal(hist[0].previousExpiresAt?.getTime(), pkg.expiresAt.getTime());
  });

  test("העברת יתרה בין לקוחות: חלקית/מלאה, שומרת סוג ותוקף ושיוך תשלום, ללא שעות חדשות או יתרה שלילית, בלי כפילות", async () => {
    const src = await activePackage(ids.a, { minutesRemaining: 180 });
    await assert.rejects(cards.transferPackageBalance({ packageId: src.id, adminId: ids.admin, toUserId: ids.b, minutes: 240, reason: "העברה", clientKey: key() }), /יתרה/);
    await assert.rejects(cards.transferPackageBalance({ packageId: src.id, adminId: ids.admin, toUserId: ids.a, minutes: 60, reason: "העברה", clientKey: key() }), /אותו לקוח/);
    const k = key();
    const t1 = await cards.transferPackageBalance({ packageId: src.id, adminId: ids.admin, toUserId: ids.b, minutes: 60, reason: "בקשת הלקוח", clientKey: k });
    const replay = await cards.transferPackageBalance({ packageId: src.id, adminId: ids.admin, toUserId: ids.b, minutes: 60, reason: "בקשת הלקוח", clientKey: k });
    assert.equal(replay.targetPackageId, t1.targetPackageId);
    const [a, b] = await Promise.all([prisma.hoursPackage.findUniqueOrThrow({ where: { id: src.id } }), prisma.hoursPackage.findUniqueOrThrow({ where: { id: t1.targetPackageId } })]);
    assert.equal(a.minutesRemaining, 120);
    assert.equal(b.minutesRemaining, 60);
    assert.equal(b.minutesTotal, 60);
    assert.equal(b.userId, ids.b);
    assert.equal(b.workshop, a.workshop);
    assert.equal(b.expiresAt.getTime(), a.expiresAt.getTime());
    assert.equal(b.paymentId, null); // התשלום נשאר משויך לכרטיסיית המקור ולבעליו
    assert.equal(b.transferredFromPackageId, src.id);
    assert.equal(b.pricePaidAgorot, 0);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: a.paymentId! } });
    assert.equal(payment.userId, ids.a);
    // העברה מלאה של היתרה שנותרה, ואחריה אין מה להעביר
    await cards.transferPackageBalance({ packageId: src.id, adminId: ids.admin, toUserId: ids.b, minutes: 120, reason: "יתרה מלאה", clientKey: key() });
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: src.id } })).minutesRemaining, 0);
    await assert.rejects(cards.transferPackageBalance({ packageId: src.id, adminId: ids.admin, toUserId: ids.b, minutes: 15, reason: "עוד", clientKey: key() }), /יתרה/);
    const total = await prisma.hoursPackage.aggregate({ _sum: { minutesRemaining: true }, where: { OR: [{ id: src.id }, { transferredFromPackageId: src.id }] } });
    assert.equal(total._sum.minutesRemaining, 180); // לא נוצרו שעות חדשות
  });

  test("העברות מקבילות מאותה כרטיסייה אינן חורגות מהיתרה", async () => {
    const src = await activePackage(ids.a, { minutesRemaining: 60 });
    const results = await Promise.allSettled([1, 2, 3].map(() => cards.transferPackageBalance({ packageId: src.id, adminId: ids.admin, toUserId: ids.b, minutes: 60, reason: "מקביל", clientKey: key() })));
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: src.id } })).minutesRemaining, 0);
  });

  test("רכישה ידנית (מזומן/העברה): דורשת אישור מפורש, מתעדת סכום/אמצעי/מועד/מנהל, בלי עסקת Grow, ופעם אחת למפתח", async () => {
    const base = { userId: ids.a, adminId: ids.admin, hours: 5, workshop: false, amountAgorot: 30000, method: "CASH", paidOn: "2026-11-20", reference: "קבלה 1001" };
    await assert.rejects(cards.activateManualPurchase({ ...base, confirmReceived: false, clientKey: key() }), /לאשר במפורש/);
    await assert.rejects(cards.activateManualPurchase({ ...base, method: "CHECK", confirmReceived: true, clientKey: key() }), /אמצעי/);
    const k = key();
    const r = await cards.activateManualPurchase({ ...base, confirmReceived: true, clientKey: k });
    const again = await cards.activateManualPurchase({ ...base, confirmReceived: true, clientKey: k });
    assert.equal(again.packageId, r.packageId);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: r.paymentId } });
    assert.equal(payment.provider, "manual");
    assert.equal(payment.status, "SUCCEEDED");
    assert.equal(payment.manualMethod, "CASH");
    assert.equal(payment.manualRecordedById, ids.admin);
    assert.equal(payment.providerPaymentId, null);
    const pkg = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: r.packageId } });
    assert.equal(pkg.minutesRemaining, 300);
    assert.equal(pkg.regularHourlyAgorotAtPurchase, 7500);
    assert.equal(await prisma.hoursPackage.count({ where: { userId: ids.a } }), 1);
    // לא נוצרה שום רשומה מול ספק התשלומים
    assert.equal(await prisma.mockProviderRecord.count({}), 0);
  });

  test("מחשבון החזר: 300 ש\"ח פחות 2 שעות × 75 = 150; הצעה בלבד, לא שלילי, מתחשב בהחזרים קודמים ובשעות שהועברו", async () => {
    const pkg = await activePackage(ids.a, { minutesRemaining: 180 });
    // אין snapshot (כרטיסייה ישנה): דורשים מחיר מאומת ידנית
    await assert.rejects(cards.quotePackageRefund({ packageId: pkg.id }), /מחיר שעה/);
    const q = await cards.quotePackageRefund({ packageId: pkg.id, verifiedHourlyAgorot: 7500 });
    assert.equal(q.usedMinutes, 120);
    assert.equal(q.suggestedRefundAgorot, 15000);
    // שעה הועברה ללקוח אחר: נחשבת כמנוצלת מבחינת הכסף של הרוכש (לא מחזירים עליה כסף)
    await cards.transferPackageBalance({ packageId: pkg.id, adminId: ids.admin, toUserId: ids.b, minutes: 60, reason: "העברה", clientKey: key() });
    const q2 = await cards.quotePackageRefund({ packageId: pkg.id, verifiedHourlyAgorot: 7500 });
    assert.equal(q2.transferredOutMinutes, 60);
    assert.equal(q2.suggestedRefundAgorot, 7500);
    // החזר קודם מקטין את התקרה
    await prisma.refund.create({ data: { paymentId: pkg.paymentId!, amountAgorot: 5000, status: "SUCCEEDED", idempotencyKey: key() } });
    const q3 = await cards.quotePackageRefund({ packageId: pkg.id, verifiedHourlyAgorot: 7500 });
    assert.equal(q3.suggestedRefundAgorot, 2500);
    // ניצול גבוה ממחיר: לא שלילי
    const heavy = await activePackage(ids.b, { minutesRemaining: 30 });
    assert.equal((await cards.quotePackageRefund({ packageId: heavy.id, verifiedHourlyAgorot: 7500 })).suggestedRefundAgorot, 0);
  });

  test("החזר ידני דרך Grow: בקשה -> ממתין -> הושלם עם סכום/מועד/אסמכתה; אין רישום כפול ואין חריגה מהסכום ששולם", async () => {
    const pkg = await activePackage(ids.a, { providerName: "make-grow" });
    const refund = await prisma.refund.create({ data: { paymentId: pkg.paymentId!, amountAgorot: 10000, status: "PENDING", idempotencyKey: key(), reason: "package_cancellation" } });
    const pending = await cards.listManualRefundQueue();
    assert.ok(pending.some((r) => r.refundId === refund.id && r.state === "PENDING_MANUAL"));
    await assert.rejects(cards.recordManualRefundCompleted({ refundId: refund.id, adminId: ids.admin, amountAgorot: 10000, refundedOn: "2026-11-25", reference: "" }), /אסמכתה/);
    await assert.rejects(cards.recordManualRefundCompleted({ refundId: refund.id, adminId: ids.admin, amountAgorot: 12000, refundedOn: "2026-11-25", reference: "GROW-REF-77" }), /סכום/);
    await cards.recordManualRefundCompleted({ refundId: refund.id, adminId: ids.admin, amountAgorot: 10000, refundedOn: "2026-11-25", reference: "GROW-REF-77" });
    await assert.rejects(cards.recordManualRefundCompleted({ refundId: refund.id, adminId: ids.admin, amountAgorot: 10000, refundedOn: "2026-11-25", reference: "GROW-REF-77" }), /כבר/);
    const done = await prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    assert.equal(done.status, "SUCCEEDED");
    const rec = await prisma.manualRefundRecord.findUniqueOrThrow({ where: { refundId: refund.id } });
    assert.equal(rec.reference, "GROW-REF-77");
    assert.equal(rec.refundedOn, "2026-11-25");
    assert.ok(!(await cards.listManualRefundQueue()).some((r) => r.refundId === refund.id));
  });

  test("ביטול כרטיסייה עם החזר: השעות שנותרו מאופסות באותה פעולה (אין כסף + שעות), ההחזר נרשם כממתין לטיפול ידני", async () => {
    const pkg = await activePackage(ids.a, { minutesRemaining: 180 });
    const res = await cards.cancelPackageWithRefund({ packageId: pkg.id, adminId: ids.admin, refundAgorot: 15000, verifiedHourlyAgorot: 7500, reason: "בקשת לקוח", clientKey: key() });
    assert.equal(res.suggestedRefundAgorot, 15000);
    const after = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    assert.equal(after.minutesRemaining, 0);
    assert.ok(after.cancelledAt);
    const refund = await prisma.refund.findUniqueOrThrow({ where: { id: res.refundId! } });
    assert.equal(refund.status, "PENDING");
    assert.equal(refund.amountAgorot, 15000);
    // סכום שונה מההצעה מחייב סיבת חריגה מפורשת
    const other = await activePackage(ids.b, { minutesRemaining: 300 });
    await assert.rejects(cards.cancelPackageWithRefund({ packageId: other.id, adminId: ids.admin, refundAgorot: 1000, verifiedHourlyAgorot: 7500, reason: "בקשה", clientKey: key() }), /חריגה/);
    await cards.cancelPackageWithRefund({ packageId: other.id, adminId: ids.admin, refundAgorot: 1000, verifiedHourlyAgorot: 7500, reason: "בקשה", overrideReason: "הסכמה עם הלקוח", clientKey: key() });
    await assert.rejects(cards.cancelPackageWithRefund({ packageId: other.id, adminId: ids.admin, refundAgorot: 0, verifiedHourlyAgorot: 7500, reason: "שוב", clientKey: key() }), /כבר בוטלה/);
  });

  // ───────────── תשתיות: מסמכים משפטיים ומנגנונים מתוזמנים ─────────────

  test("מסמכים משפטיים: בלי גרסה מפורסמת אין דרישת אישור; גרסה שלא פורסמה אינה ניתנת לאישור; אישור נשמר פעם אחת", async () => {
    assert.equal(await legal.needsAcceptance({ userId: ids.a, kind: "TERMS", context: "REGISTRATION" }), false);
    const draft = await prisma.legalDocumentVersion.create({ data: { kind: "TERMS", version: "draft-1" } });
    assert.equal(await legal.needsAcceptance({ userId: ids.a, kind: "TERMS", context: "REGISTRATION" }), false);
    await assert.rejects(legal.recordLegalAcceptance({ userId: ids.a, documentVersionId: draft.id, context: "REGISTRATION" }), /not_published/);
    const v1 = await prisma.legalDocumentVersion.create({ data: { kind: "TERMS", version: "1.0", publishedAt: new Date(Date.now() - 1000) } });
    assert.equal(await legal.needsAcceptance({ userId: ids.a, kind: "TERMS", context: "REGISTRATION" }), true);
    const a1 = await legal.recordLegalAcceptance({ userId: ids.a, documentVersionId: v1.id, context: "REGISTRATION", method: "GOOGLE" });
    const a2 = await legal.recordLegalAcceptance({ userId: ids.a, documentVersionId: v1.id, context: "REGISTRATION", method: "GOOGLE" });
    assert.equal(a1.id, a2.id);
    assert.equal(await legal.needsAcceptance({ userId: ids.a, kind: "TERMS", context: "REGISTRATION" }), false);
    await assert.rejects(legal.recordLegalAcceptance({ userId: ids.a, documentVersionId: v1.id, context: "PURCHASE" }), /requires_reference/);
    // גרסה חדשה שפורסמה: נדרש אישור מחדש
    await prisma.legalDocumentVersion.create({ data: { kind: "TERMS", version: "1.1", publishedAt: new Date() } });
    assert.equal(await legal.needsAcceptance({ userId: ids.a, kind: "TERMS", context: "REGISTRATION" }), true);
  });

  test("אישור בהרשמה: משתמש קיים אינו נדרש; משתמש חדש (Google) נדרש, האישור נשמר לגרסה הנוכחית ואינו נדרש שוב בגרסה חדשה", async () => {
    await prisma.legalAcceptance.deleteMany({});
    await prisma.legalDocumentVersion.deleteMany({});
    const existing = await prisma.user.findUniqueOrThrow({ where: { id: ids.a } });
    const published = await legal.ensureCurrentLegalVersions(prisma, new Date(existing.createdAt.getTime() + 1));
    const again = await legal.ensureCurrentLegalVersions(prisma);
    assert.equal(again.TERMS.id, published.TERMS.id);
    assert.equal(published.TERMS.version, legal.currentLegalVersionSpec("TERMS").version);
    assert.equal(published.PRIVACY.contentHash, legal.currentLegalVersionSpec("PRIVACY").contentHash);

    assert.equal(await legal.registrationAcceptanceRequired(existing), false);
    const fresh = await prisma.user.create({ data: { name: "pol new google user", role: "CLIENT" } });
    assert.equal(await legal.registrationAcceptanceRequired(fresh), true);
    await prisma.$transaction((tx) => legal.recordRegistrationAcceptance({ userId: fresh.id, method: "GOOGLE" }, tx));
    const rows = await prisma.legalAcceptance.findMany({ where: { userId: fresh.id }, include: { documentVersion: true } });
    assert.deepEqual(rows.map((r) => r.documentVersion.kind).sort(), ["PRIVACY", "TERMS"]);
    assert.ok(rows.every((r) => r.method === "GOOGLE" && r.context === "REGISTRATION" && r.acceptedAt instanceof Date));
    assert.equal(await legal.registrationAcceptanceRequired(fresh), false);
    // תקנון מעודכן: משתמש שכבר אישר אינו נדרש לאשר מחדש
    await prisma.legalDocumentVersion.create({ data: { kind: "TERMS", version: "next", publishedAt: new Date() } });
    assert.equal(await legal.registrationAcceptanceRequired(fresh), false);
    assert.equal(await legal.registrationAcceptanceRequired({ ...existing, role: "ADMIN" }), false);
    await prisma.legalAcceptance.deleteMany({ where: { userId: fresh.id } });
    await prisma.user.delete({ where: { id: fresh.id } });
  });

  test("נעילת עבודה מתוזמנת: ריצה מקבילה נדחית, ריצה שנתקעה נלקחת", async () => {
    const now = new Date();
    const r1 = await cronLock.acquireCronRun(prisma, { job: "payment-recovery", period: "2026-11", trigger: "test", now });
    assert.ok(r1);
    assert.equal(await cronLock.acquireCronRun(prisma, { job: "payment-recovery", period: "2026-11", trigger: "test", now }), null);
    const later = new Date(now.getTime() + 31 * 60_000);
    const r3 = await cronLock.acquireCronRun(prisma, { job: "payment-recovery", period: "2026-11", trigger: "test", now: later });
    assert.ok(r3 && r3.id !== r1!.id);
    await cronLock.finishCronRun(prisma, r3!.id, "SUCCEEDED", { checked: 0 });
    assert.equal((await prisma.cronRun.findUniqueOrThrow({ where: { id: r1!.id } })).status, "FAILED");
  });

  test("תשלום ממתין מעל 48 שעות: אימות אחרון אחד, סימון חד-פעמי לבירור, בלי ביטול ובלי הפעלת כרטיסייה", async () => {
    const started = await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider });
    await prisma.payment.update({ where: { id: started.paymentId }, data: { createdAt: new Date(Date.now() - 49 * HOUR) } });
    const s1 = await stale.handleStalePendingPayments({ provider });
    assert.deepEqual(s1, { stale: 1, resolved: 0, flagged: 1, errors: 0 });
    const s2 = await stale.handleStalePendingPayments({ provider });
    assert.equal(s2.stale, 0);
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).status, "PENDING");
    assert.equal(await prisma.hoursPackage.count({ where: { userId: ids.a } }), 0);
    assert.equal((await stale.listStalePendingPayments()).length, 1);
  });

  test("תשלום ממתין מעל 48 שעות ששולם בפועל: האימות האחרון מפעיל את הכרטיסייה פעם אחת בלבד", async () => {
    const started = await pkgs.startPackagePurchase({ userId: ids.b, hours: 5, clientKey: key(), provider });
    await provider.completeCheckout(started.providerPaymentId!, "success");
    await prisma.payment.update({ where: { id: started.paymentId }, data: { createdAt: new Date(Date.now() - 50 * HOUR) } });
    const s = await stale.handleStalePendingPayments({ provider });
    assert.equal(s.resolved, 1);
    await stale.handleStalePendingPayments({ provider });
    assert.equal(await prisma.hoursPackage.count({ where: { userId: ids.b } }), 1);
  });

  // ───────────── F: 1+2 ביתרה, מחיר מקורי בחיובים, מתג, הנחת כרטיסייה, הצהרת גיל ─────────────

  test("קפסולה 1+2 בכרטיסייה: שעת שכירות מנכה שעתיים; ביטול מזכה מחזיר את שתי השעות; השלמה בכסף במחיר כפול", async () => {
    await activePackage(ids.a); // 300 דקות
    const combo = await balanceBooking(ids.a, slot(), "ROOM1_2");
    assert.equal(combo.paidFromBalanceMinutes, 120);
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({ where: { userId: ids.a } })).minutesRemaining, 180);
    const r = await payBooking.cancelBooking({ appointmentId: combo.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(combo.startTime.getTime() - 30 * HOUR) });
    assert.equal(r.minutesRestored, 120);
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({ where: { userId: ids.a } })).minutesRemaining, 300);

    // יתרה חלקית (שעה אחת) לשעת 1+2: שעה מהיתרה + השלמה בכסף של שעת חדר רגיל; בלי יתרה — מחיר כפול מלא
    await prisma.hoursPackage.updateMany({ where: { userId: ids.a }, data: { minutesRemaining: 60 } });
    const hold = await payBooking.holdRoom({ userId: ids.a, roomKey: "ROOM1_2", ...slot(), source: "ADMIN" });
    const partial = await payBooking.quoteHold({ appointmentId: hold.id, userId: ids.a });
    assert.equal(partial.packageMinutes, 60);
    assert.equal(partial.cashAgorot, 7500);
    const cash = await payBooking.quoteHold({ appointmentId: hold.id, userId: ids.a, useBalance: false });
    assert.equal(cash.cashAgorot, 15000);
    // יתרה לא מספקת לאישור מיתרה בלבד: נדחה בלי ניכוי חלקי
    await assert.rejects(payBooking.confirmBookingFromBalance({ appointmentId: hold.id, userId: ids.a, provider }), { code: "INSUFFICIENT_BALANCE", reason: "INSUFFICIENT_BALANCE" });
    assert.equal((await prisma.hoursPackage.findFirstOrThrow({ where: { userId: ids.a } })).minutesRemaining, 60);
  });

  test("שינוי מחירון אחרי ההזמנה אינו משנה את החיוב: חוב אי הגעה לפי המחיר שנשמר בהזמנה", async () => {
    const hold = await payBooking.holdRoom({ userId: ids.a, roomKey: "ROOM3", ...slot(), source: "ADMIN" });
    const snap = await prisma.appointment.findUniqueOrThrow({ where: { id: hold.id } });
    assert.equal(snap.agreedPriceAgorot, 7500);
    await prisma.appointment.update({ where: { id: hold.id }, data: { status: "CONFIRMED", holdExpiresAt: null } });
    await prisma.regularPricing.update({ where: { id: "default" }, data: { hourlyAgorot: 9000 } });
    try {
      const q = await charges.quoteNoShow({ appointmentId: hold.id });
      assert.equal(q.amountAgorot, 7500);
      const r = await charges.recordNoShow({ appointmentId: hold.id, adminId: ids.admin, confirm: true, expectedAmountAgorot: 7500, now: new Date(snap.endTime.getTime() + HOUR) });
      assert.equal(r.chargedAgorot, 7500);
    } finally {
      await prisma.regularPricing.update({ where: { id: "default" }, data: { hourlyAgorot: 7500 } });
    }
  });

  test("חוב לפי המחיר הכולל הנחה: אי הגעה במחיר הסופי, חריגה יחסית לתעריף המוזל", async () => {
    const a1 = await confirmedUnpaid(ids.a, "ROOM3", slot(), 5625);
    await prisma.appointment.update({ where: { id: a1.id }, data: { agreedListPriceAgorot: 7500, agreedDiscountAgorot: 1875 } });
    assert.equal((await charges.quoteNoShow({ appointmentId: a1.id })).amountAgorot, 5625);
    const a2 = await confirmedUnpaid(ids.a, "ROOM3", slot(), 5625);
    const q = await charges.quoteOverrun({ appointmentId: a2.id, minutes: 20 });
    assert.equal(q.amountAgorot, 1875); // 20/60 × 5625
    const r = await charges.recordOverrun({ appointmentId: a2.id, adminId: ids.admin, minutes: 20, charge: true, confirm: true, expectedAmountAgorot: 1875, reason: "חריגה", now: new Date(a2.endTime.getTime() + HOUR) });
    assert.equal(r.chargedAgorot, 1875);
  });

  test("הזמנה ישנה בלי מחיר שמור: אין ניחוש — חיוב רק עם מחיר שהמנהל הזין ואישר; ביטול מאוחר אוטומטי לא נוצר", async () => {
    const old = await confirmedUnpaid(ids.a, "ROOM3", slot(), null);
    await assert.rejects(charges.quoteNoShow({ appointmentId: old.id }), /אין מחיר היסטורי/);
    const q = await charges.quoteNoShow({ appointmentId: old.id, verifiedPriceAgorot: 7000 });
    assert.equal(q.priceSource, "ADMIN_VERIFIED");
    const r = await charges.recordNoShow({ appointmentId: old.id, adminId: ids.admin, confirm: true, expectedAmountAgorot: 7000, verifiedPriceAgorot: 7000, now: new Date(old.endTime.getTime() + HOUR) });
    assert.equal(r.chargedAgorot, 7000);

    const old2 = await confirmedUnpaid(ids.a, "ROOM3", slot(), null);
    const c = await payBooking.cancelBooking({ appointmentId: old2.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(old2.startTime.getTime() - HOUR) });
    assert.equal(c.outcome, "CANCELLED_NO_PAYMENT");
    assert.equal(await prisma.debt.count({ where: { sourceAppointmentId: old2.id } }), 0);
    const m = await charges.createLateCancelDebtManually({ appointmentId: old2.id, adminId: ids.admin, verifiedPriceAgorot: 7000, confirm: true, expectedAmountAgorot: 7000, reason: "מחיר מאומת מול הלקוח" });
    assert.equal(m.amountAgorot, 7000);
    await assert.rejects(charges.createLateCancelDebtManually({ appointmentId: old2.id, adminId: ids.admin, verifiedPriceAgorot: 7000, confirm: true, expectedAmountAgorot: 7000, reason: "שוב" }), /מכוסה|כבר קיים/);
  });

  test("מתג חובות אוטומטיים כבוי: ביטול מאוחר אינו יוצר חוב (מנהל יכול ליצור ידנית)", async () => {
    delete process.env.POLICY_AUTO_DEBTS_ENABLED;
    try {
      const late = await confirmedUnpaid(ids.a);
      const r = await payBooking.cancelBooking({ appointmentId: late.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(late.startTime.getTime() - HOUR) });
      assert.equal(r.outcome, "CANCELLED_NO_PAYMENT");
      assert.equal(await prisma.debt.count({ where: { sourceAppointmentId: late.id } }), 0);
    } finally {
      process.env.POLICY_AUTO_DEBTS_ENABLED = "true";
    }
  });

  test("הנחת התנסות לכרטיסיית 5 שעות ראשונה: 300 -> 225 מהמחיר במסד; פעם אחת; לא על 10 שעות או סדנאות; רכישה שנכשלה/ננטשה אינה מבזבזת את ההטבה", async () => {
    await prisma.user.update({ where: { id: ids.a }, data: { trialDiscountUsedAt: null } });
    // (רכישה פתוחה אחת לכל לקוח: כל רכישה נסגרת לפני הבאה)
    const ten = await pkgs.startPackagePurchase({ userId: ids.a, hours: 10, clientKey: key(), provider });
    assert.equal(ten.discountAgorot, 0);
    await provider.completeCheckout(ten.providerPaymentId!, "failure");
    await pkgs.finalizePackagePayment({ paymentId: ten.paymentId, provider });
    const ws = await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, workshop: true, clientKey: key(), provider });
    assert.equal(ws.discountAgorot, 0);
    await provider.completeCheckout(ws.providerPaymentId!, "failure");
    await pkgs.finalizePackagePayment({ paymentId: ws.paymentId, provider });

    const k1 = key();
    const first = await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: k1, provider });
    assert.equal(first.listPriceAgorot, 30000);
    assert.equal(first.discountAgorot, 7500);
    assert.equal(first.amountAgorot, 22500);
    const replay = await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: k1, provider });
    assert.equal(replay.paymentId, first.paymentId);

    // רכישה שנכשלה: ההטבה משתחררת
    await provider.completeCheckout(first.providerPaymentId!, "failure");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: first.paymentId, provider })).outcome, "PAYMENT_FAILED");
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: ids.a } })).trialDiscountReservedPaymentId, null);

    // רכישה שננטשה (נשארה ממתינה): לחיצה נוספת ממשיכה אותה עם אותה הנחה; התחלה מחדש (אחרי אימות שלא שולמה) מעבירה
    // את ההטבה לרכישה החדשה, והקודמת מסומנת "הוחלפה"
    const abandoned = await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider });
    assert.equal(abandoned.discountAgorot, 7500);
    const resumed = await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider });
    assert.equal(resumed.paymentId, abandoned.paymentId);
    assert.equal((await pkgs.restartPackagePurchase({ userId: ids.a, paymentId: abandoned.paymentId, provider })).restarted, true);
    const next = await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider });
    assert.equal(next.discountAgorot, 7500);
    const old = await prisma.payment.findUniqueOrThrow({ where: { id: abandoned.paymentId } });
    assert.equal(old.status, "CANCELLED");
    assert.equal(old.failureCode, "superseded_by_customer");

    await provider.completeCheckout(next.providerPaymentId!, "success");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: next.paymentId, provider })).outcome, "PACKAGE_ACTIVATED");
    const pkg = await prisma.hoursPackage.findFirstOrThrow({ where: { paymentId: next.paymentId } });
    assert.equal(pkg.pricePaidAgorot, 22500); // הסכום ששולם בפועל, לחישובי החזר וקבלות
    const user = await prisma.user.findUniqueOrThrow({ where: { id: ids.a } });
    assert.ok(user.trialDiscountUsedAt);
    assert.equal(user.trialDiscountReservedPaymentId, null);
    // הטבה אחת ללקוח: לא בכרטיסייה נוספת
    assert.equal((await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider })).discountAgorot, 0);
    assert.equal((await cards.quotePackageRefund({ packageId: pkg.id })).paidAgorot, 22500);
  });

  test("הנחת כרטיסייה: רכישות מקבילות אינן מקבלות את ההטבה פעמיים", async () => {
    await prisma.user.update({ where: { id: ids.b }, data: { trialDiscountUsedAt: null } });
    await Promise.allSettled([1, 2, 3].map(() => pkgs.startPackagePurchase({ userId: ids.b, hours: 5, clientKey: key(), provider })));
    const live = await prisma.payment.count({ where: { userId: ids.b, purpose: "PACKAGE", status: "PENDING", discountAgorot: { gt: 0 } } });
    assert.ok(live <= 1, "discounted pending payments: " + live);
  });

  test("הצהרת גיל: משתמש ותיק בלי הצהרה אינו יכול לרכוש או להזמין עד שיצהיר, אך יכול לבטל הזמנה קיימת", async () => {
    const { getMissingBookingDetails } = await import("@/lib/profile");
    await prisma.user.update({ where: { id: ids.a }, data: { adultDeclaredAt: null } });
    await assert.rejects(pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider }), /18/);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: ids.a } });
    assert.ok(getMissingBookingDetails(u).includes("adultDeclaration"));
    const appt = await confirmedUnpaid(ids.a);
    const c = await payBooking.cancelBooking({ appointmentId: appt.id, requester: { id: ids.a, role: "CLIENT" }, provider, now: new Date(appt.startTime.getTime() - 30 * HOUR) });
    assert.equal(c.outcome, "CANCELLED_NO_PAYMENT");
    await prisma.user.update({ where: { id: ids.a }, data: { adultDeclaredAt: new Date(), adultDeclarationSource: "PRE_ACTION" } });
    assert.ok((await pkgs.startPackagePurchase({ userId: ids.a, hours: 5, clientKey: key(), provider })).paymentId);
  });

  test("הזמנת משמרת (גם שבוטלה ונותקה מהמפגש) אינה מקבלת פעולות מדיניות: אין חוב ביטול, אי הגעה או העברה", async () => {
    const room = await prisma.room.findUniqueOrThrow({ where: { key: "ROOM3" } });
    const s = slot();
    const orphan = await prisma.appointment.create({ data: { userId: ids.a, roomId: room.id, ...s, status: "CANCELLED", source: "SHIFT", agreedPriceAgorot: 7500 } });
    await assert.rejects(charges.createLateCancelDebtManually({ appointmentId: orphan.id, adminId: ids.admin, confirm: true, expectedAmountAgorot: 7500, reason: "בדיקה" }), /משמרת/);
    const live = await prisma.appointment.create({ data: { userId: ids.a, roomId: room.id, ...slot(), status: "CONFIRMED", source: "SHIFT", agreedPriceAgorot: 7500 } });
    await assert.rejects(charges.transferAppointmentRoom({ appointmentId: live.id, adminId: ids.admin, toRoomKey: "ROOM4", reason: "בדיקה" }), /משמרת/);
    assert.equal(await prisma.debt.count({ where: { sourceAppointmentId: { in: [orphan.id, live.id] } } }), 0);
  });
});
