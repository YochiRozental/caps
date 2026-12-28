import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { RoomKey } from "@/generated/prisma/client";
import type { PaymentProvider } from "@/lib/payments/provider";

// בדיקות אינטגרציה מול PostgreSQL מקומי ייעודי (נפרד ממסד בדיקות המקביליות הקיים, שמוחק את כל ההזמנות).
// רצות רק כש-PAYMENTS_TEST_DATABASE_URL מוגדר ומצביע על מסד מקומי בשם *_test. דוגמה:
//   PAYMENTS_TEST_DATABASE_URL=postgresql://user:pass@localhost:5433/clinics_payments_test npm test
const testUrl = process.env.PAYMENTS_TEST_DATABASE_URL;

function assertLocalTestDatabase(url: string) {
  const parsed = new URL(url);
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  const name = parsed.pathname.replace(/^\//, "");
  if (!local || !name.endsWith("_test")) {
    throw new Error("PAYMENTS_TEST_DATABASE_URL חייב להצביע על מסד מקומי ששמו מסתיים ב-_test");
  }
}

// משתמש מחובר לנתיבים ציבוריים שמזהים אותו (תפוסת היום)
let session: { user: { id: string } } | null = null;
mock.module("@/auth", { namedExports: { auth: async () => session } });

const SECRET = "integration-test-secret-0123456789";
const MIN = 60_000;

describe("תשלום על הזמנה והחזקת חדרים: מול PostgreSQL מקומי", { skip: !testUrl && "PAYMENTS_TEST_DATABASE_URL לא מוגדר" }, () => {
  type Db = typeof import("@/lib/prisma").prisma;
  let prisma: Db;
  let booking: typeof import("@/lib/booking");
  let svc: typeof import("@/lib/payments/booking-payment");
  let MockPaymentProvider: typeof import("@/lib/payments/testing/mock-provider").MockPaymentProvider;
  let PrismaMockStore: typeof import("@/lib/payments/mock-store").PrismaMockStore;
  let WebhookVerificationError: typeof import("@/lib/payments/provider").WebhookVerificationError;

  let provider: InstanceType<typeof MockPaymentProvider>;
  let userA: string;
  let userB: string;
  let adminId: string;
  let mondayMs: number;

  /** שעה אחת בשעה נתונה (UTC) ביום שני בעוד ~90 יום: בתוך שעות הפעילות של ירושלים */
  const slot = (hour: number) => {
    const startTime = new Date(mondayMs + hour * 3600_000);
    return { startTime, endTime: new Date(startTime.getTime() + 3600_000) };
  };

  const newProvider = () => new MockPaymentProvider(SECRET, new PrismaMockStore(prisma));

  async function wipe() {
    await prisma.creditUsage.deleteMany({});
    await prisma.packageUsage.deleteMany({});
    await prisma.credit.deleteMany({});
    await prisma.refund.deleteMany({});
    await prisma.paymentAttempt.deleteMany({});
    await prisma.hoursPackage.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.debtSettlement.deleteMany({});
    await prisma.debt.deleteMany({});
    await prisma.webhookEvent.deleteMany({});
    await prisma.mockProviderRecord.deleteMany({});
    await prisma.appointment.deleteMany({});
  }

  before(async () => {
    assertLocalTestDatabase(testUrl!);
    process.env.DATABASE_URL = testUrl;
    ({ prisma } = await import("@/lib/prisma"));
    booking = await import("@/lib/booking");
    svc = await import("@/lib/payments/booking-payment");
    ({ MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider"));
    ({ PrismaMockStore } = await import("@/lib/payments/mock-store"));
    ({ WebhookVerificationError } = await import("@/lib/payments/provider"));
    const { jerusalemParts } = await import("@/lib/opening-hours");
    const { dayLimit } = await import("@/lib/shabbat/rules");

    const d = new Date();
    d.setDate(d.getDate() + 90);
    while (jerusalemParts(d).weekday !== 1 || dayLimit(jerusalemParts(d).date)) d.setDate(d.getDate() + 1);
    d.setUTCHours(0, 0, 0, 0);
    mondayMs = d.getTime();

    await wipe();
    await prisma.user.deleteMany({ where: { email: { startsWith: "pay-" } } });
    const mk = (n: string, role: "CLIENT" | "ADMIN" = "CLIENT") =>
      prisma.user.create({
        data: { name: `pay ${n}`, email: `pay-${n}@test.local`, passwordHash: "x", gender: "MALE", status: "APPROVED", role },
      });
    userA = (await mk("a")).id;
    userB = (await mk("b")).id;
    adminId = (await mk("admin", "ADMIN")).id;
    // משתמשי הבדיקה הכלליים "כבר ניצלו" את הנחת ההזמנה הראשונה, כדי שכל הבדיקות הקיימות (לא קשורות להנחה)
    // ימשיכו לבדוק מחיר מלא כרגיל. בדיקות ההנחה עצמה (בהמשך הקובץ) יוצרות משתמשים חדשים וזכאים ייעודית
    await markTrialDiscountUsed([userA, userB, adminId]);
  });

  /** מסמן משתמשים כמי שכבר ניצלו את ההטבה (לא זכאים) ומנקה "מקום" שמור, לבסיס נקי בין בדיקות */
  function markTrialDiscountUsed(userIds: string[]) {
    return prisma.user.updateMany({
      where: { id: { in: userIds } },
      data: { trialDiscountUsedAt: new Date("2020-01-01T00:00:00Z"), trialDiscountReservedAppointmentId: null },
    });
  }

  beforeEach(async () => {
    await wipe();
    await markTrialDiscountUsed([userA, userB, adminId]);
    provider = newProvider();
  });

  after(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { email: { startsWith: "pay-" } } });
    await prisma.$disconnect();
  });

  const hold = (userId: string, roomKey: RoomKey, hour: number, extra: { now?: Date } = {}) =>
    svc.holdRoom({ userId, roomKey, ...slot(hour), source: "WEB", ...extra });


  /**
   * שמירה נוספת לאותו לקוח. דרך האתר/הטלפון אין יותר מצב כזה (שמירה אחת ללקוח), אבל הוא קיים עבור
   * שמירות שנוצרו לפני הכלל ועדיין פעילות — ולכן הגנות הכסף/ההנחה חייבות להמשיך לעמוד בו.
   */
  async function extraHold(userId: string, roomKey: RoomKey, hour: number) {
    const h = await svc.holdRoom({ userId, roomKey, ...slot(hour), source: "ADMIN" });
    return prisma.appointment.update({ where: { id: h.id }, data: { source: "WEB" } });
  }

  /** מסלול מלא עד תשלום ממתין אצל הספק */
  async function holdAndStart(userId: string, roomKey: RoomKey, hour: number) {
    const h = await hold(userId, roomKey, hour);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId, provider });
    return { hold: h, started };
  }

  const apptOf = (id: string) => prisma.appointment.findUniqueOrThrow({ where: { id } });
  const payOf = (id: string) => prisma.payment.findUniqueOrThrow({ where: { id } });
  const userOf = (id: string) => prisma.user.findUniqueOrThrow({ where: { id } });

  /** משתמש חדש וזכאי (trialDiscountUsedAt=null), ייעודי לבדיקות ההנחה בלבד — לא נוגע ב-userA/userB/adminId */
  let discountUserCounter = 0;
  async function mkEligibleUser() {
    discountUserCounter++;
    const u = await prisma.user.create({
      data: { name: `pay disc ${discountUserCounter}`, email: `pay-disc-${discountUserCounter}@test.local`, passwordHash: "x", gender: "MALE", status: "APPROVED" },
    });
    return u.id;
  }

  // ───────────── החזקות ─────────────

  test("החזקה פעילה חוסמת הזמנה מתחרה (החזקה אחרת והזמנה רגילה), ונמשכת 10 דקות", async () => {
    const before = Date.now();
    const h = await hold(userA, "ROOM3", 10);
    assert.equal(h.status, "PENDING_PAYMENT");
    assert.equal(h.paymentStatus, "UNPAID");
    const ttl = h.holdExpiresAt!.getTime() - before;
    assert.ok(ttl >= 10 * MIN - 2000 && ttl <= 10 * MIN + 5000, `ttl=${ttl}`);

    await assert.rejects(() => hold(userB, "ROOM3", 10), booking.BookingError);
    await assert.rejects(
      () => booking.createAppointment({ userId: userB, roomKey: "ROOM3", ...slot(10), source: "WEB" }),
      booking.BookingError
    );
    // חדר משולב מתנגש עם חדר 1 גם דרך החזקה
    await hold(userA, "ROOM1", 11);
    await assert.rejects(() => hold(userB, "ROOM1_2", 11), booking.BookingError);
    // חדר אחר באותה שעה פנוי
    await hold(userB, "ROOM4", 10);
  });

  test("החזקה שפגה משחררת את החדר גם בלי שהניקוי רץ", async () => {
    const h = await hold(userA, "ROOM3", 10);
    // פקיעה בפועל: מקדמים את תאריך הפקיעה לעבר, בלי להפעיל שום ניקוי
    await prisma.appointment.update({ where: { id: h.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");

    const day = await prisma.appointment.findMany({ where: booking.blockingAppointmentWhere(new Date()) });
    assert.equal(day.length, 0, "החזקה שפגה לא נספרת כחוסמת");

    const legacy = await booking.createAppointment({ userId: userB, roomKey: "ROOM3", ...slot(10), source: "WEB" });
    assert.equal(legacy.status, "CONFIRMED");
  });

  test("מקביליות: 12 החזקות לאותו חדר ושעה, בדיוק אחת מצליחה", async () => {
    for (let round = 0; round < 3; round++) {
      await wipe();
      const users = [userA, userB, adminId];
      const results = await Promise.allSettled(
        Array.from({ length: 12 }, (_, i) => svc.holdRoom({ userId: users[i % 3], roomKey: "ROOM3", ...slot(10), source: i % 3 === 2 ? "ADMIN" : "WEB" }))
      );
      const ok = results.filter((r) => r.status === "fulfilled");
      const unexpected = results.filter((r) => r.status === "rejected" && !(r.reason instanceof booking.BookingError));
      // userA ו-userB מבקשים כל אחד 4 פעמים: אותו משתמש בדיוק על אותו טווח מקבל את אותה החזקה (אידמפוטנטי)
      const ids = new Set(ok.map((r) => (r as PromiseFulfilledResult<{ id: string }>).value.id));
      assert.equal(unexpected.length, 0, String(unexpected.map((r) => (r as PromiseRejectedResult).reason)));
      assert.equal(ids.size, 1, `סבב ${round}: החזקה אחת בלבד`);
      assert.equal(await prisma.appointment.count({ where: { status: "PENDING_PAYMENT" } }), 1);
    }
  });

  test("מקביליות: ROOM1 מול ROOM1_2 וההזמנה הרגילה, לעולם לא חפיפה", async () => {
    for (let round = 0; round < 10; round++) {
      await wipe();
      const results = await Promise.allSettled([
        svc.holdRoom({ userId: userA, roomKey: "ROOM1", ...slot(12), source: "WEB" }),
        svc.holdRoom({ userId: userB, roomKey: "ROOM1_2", ...slot(12), source: "WEB" }),
        booking.createAppointment({ userId: adminId, roomKey: "ROOM2", ...slot(12), source: "ADMIN" }),
      ]);
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const other = results.filter((r) => r.status === "rejected" && !(r.reason instanceof booking.BookingError));
      assert.equal(other.length, 0);
      // ROOM1 ו-ROOM2 אינם מתנגשים זה בזה, אך ROOM1_2 מתנגש בשניהם: או {1,2} או {1_2}
      const rows = await prisma.appointment.findMany({ include: { room: true } });
      const keys = rows.map((r) => r.room.key).sort();
      assert.ok(
        JSON.stringify(keys) === JSON.stringify(["ROOM1", "ROOM2"]) || JSON.stringify(keys) === JSON.stringify(["ROOM1_2"]),
        `סבב ${round}: ${keys} (ok=${ok})`
      );
    }
  });

  test("לחיצה כפולה/רענון: אותה החזקה מוחזרת ואין כפילות", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => hold(userA, "ROOM3", 9)));
    assert.equal(new Set(results.map((r) => r.id)).size, 1);
    assert.equal(await prisma.appointment.count({}), 1);
  });

  test("טלפון (IVR): ההתנהגות הקודמת נשמרת — שמירת האתר חוסמת, ותקרת 3 החזקות", async () => {
    const web = await hold(userA, "ROOM3", 9);
    const ivr = (roomKey: RoomKey, hour: number) => svc.holdRoom({ userId: userA, roomKey, ...slot(hour), source: "IVR" });
    await assert.rejects(() => ivr("ROOM3", 9), { code: "ROOM_TAKEN" });
    await assert.rejects(() => booking.createAppointment({ userId: userA, roomKey: "ROOM3", ...slot(9), source: "IVR" }), { code: "ROOM_TAKEN" });
    const first = await ivr("ROOM3", 10);
    assert.equal((await ivr("ROOM3", 10)).id, first.id);
    await ivr("ROOM3", 11);
    await assert.rejects(() => ivr("ROOM3", 12), { code: "HOLD_LIMIT" });
    assert.equal((await apptOf(web.id)).status, "PENDING_PAYMENT", "הטלפון לא משחרר את שמירת האתר");
    assert.equal((await apptOf(first.id)).status, "PENDING_PAYMENT");
  });

  // ───────────── שמירה זמנית אחת ללקוח ─────────────

  const activeHolds = (userId: string) =>
    prisma.appointment.findMany({ where: { userId, status: "PENDING_PAYMENT", holdExpiresAt: { gt: new Date() } }, include: { room: true } });

  test("חזרה לשעה השמורה: אותה הזמנה, בלי איפוס הזמן; לאחרים היא תפוסה", async () => {
    const first = await hold(userA, "ROOM3", 10);
    assert.equal(first.resumed, false);
    // בדיקת מועדים אחרים אינה כתיבה, והשמירה נשארת
    const later = new Date(Date.now() + 4 * MIN);
    const again = await hold(userA, "ROOM3", 10, { now: later });
    assert.equal(again.id, first.id);
    assert.equal(again.resumed, true);
    assert.equal(again.holdExpiresAt!.getTime(), first.holdExpiresAt!.getTime(), "הזמן לא מתאפס");
    assert.equal(await prisma.appointment.count({}), 1);
    await assert.rejects(() => hold(userB, "ROOM3", 10), { code: "ROOM_TAKEN" });
    await assert.rejects(() => svc.holdRoom({ userId: userB, roomKey: "ROOM3", ...slot(10), source: "IVR" }), { code: "ROOM_TAKEN" });
  });

  test("מעבר לשעה אחרת משחרר את הקודמת, ורק כשהחדשה פנויה", async () => {
    const first = await hold(userA, "ROOM3", 10);
    await hold(userB, "ROOM3", 11);
    await assert.rejects(() => hold(userA, "ROOM3", 11), { code: "ROOM_TAKEN" });
    assert.equal((await apptOf(first.id)).status, "PENDING_PAYMENT", "כישלון משאיר את השמירה הקודמת");
    assert.equal((await apptOf(first.id)).holdExpiresAt!.getTime(), first.holdExpiresAt!.getTime());

    const next = await hold(userA, "ROOM3", 12);
    assert.equal((await apptOf(first.id)).status, "CANCELLED");
    assert.deepEqual((await activeHolds(userA)).map((h) => h.id), [next.id]);
    assert.equal((await hold(userB, "ROOM3", 10)).status, "PENDING_PAYMENT", "השעה ששוחררה פנויה לאחרים");
  });

  test("חדר משולב וחדר סדנאות: חפיפה עם השמירה של עצמי אינה חוסמת, של אחרים כן", async () => {
    const single = await hold(userA, "ROOM1", 10);
    const combo = await hold(userA, "ROOM1_2", 10);
    assert.equal((await apptOf(single.id)).status, "CANCELLED");
    const back = await hold(userA, "ROOM2", 10);
    assert.equal((await apptOf(combo.id)).status, "CANCELLED");

    await hold(userB, "ROOM1", 10);
    await assert.rejects(() => hold(userA, "ROOM1_2", 10), { code: "ROOM_TAKEN" });
    assert.equal((await apptOf(back.id)).status, "PENDING_PAYMENT");

    const workshop = await hold(userA, "WORKSHOP", 10);
    assert.equal((await apptOf(back.id)).status, "CANCELLED");
    assert.deepEqual((await activeHolds(userA)).map((h) => h.id), [workshop.id]);
  });

  test("תשלום פתוח ב-GROW: השמירה לא משוחררת, גם אם שולם וטרם אומת; אחרי כישלון או ביטול מפורש כן", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await assert.rejects(() => hold(userA, "ROOM3", 11), { code: "HOLD_PAYMENT_OPEN" });
    await assert.rejects(() => booking.createAppointment({ userId: userA, roomKey: "ROOM3", ...slot(11), source: "WEB" }), { code: "HOLD_PAYMENT_OPEN" });
    await provider.completeCheckout(started.providerPaymentId, "success");
    await assert.rejects(() => hold(userA, "ROOM4", 10), { code: "HOLD_PAYMENT_OPEN" });
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");
    assert.equal((await payOf(started.paymentId)).status, "PENDING");
    assert.equal((await hold(userA, "ROOM3", 10)).id, h.id, "המשך באותה הזמנה מותר");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");

    const failed = await holdAndStart(userA, "ROOM4", 12);
    await provider.completeCheckout(failed.started.providerPaymentId, "failure");
    await svc.finalizeBookingPayment({ paymentId: failed.started.paymentId, provider });
    await hold(userA, "ROOM4", 13);
    assert.equal((await apptOf(failed.hold.id)).status, "CANCELLED");

    const cancelled = await holdAndStart(userA, "ROOM4", 14);
    await svc.cancelBooking({ appointmentId: cancelled.hold.id, requester: { id: userA, role: "CLIENT" }, provider });
    await hold(userA, "ROOM4", 15);
  });

  test("שחרור שמירה קודמת משחרר גם את הנחת ההתנסות שנשמרה לה", async () => {
    const user = await mkEligibleUser();
    const h = await hold(user, "ROOM3", 10);
    await prisma.user.update({ where: { id: user }, data: { trialDiscountReservedAppointmentId: h.id } });
    await hold(user, "ROOM3", 11);
    assert.equal((await userOf(user)).trialDiscountReservedAppointmentId, null);
  });

  test("מקביליות: אותו לקוח מבקש במקביל שעות שונות, נשארת שמירה אחת", async () => {
    for (let round = 0; round < 5; round++) {
      await wipe();
      const results = await Promise.allSettled([9, 10, 11, 12, 13, 14].map((h, i) => hold(userA, i % 2 ? "ROOM3" : "ROOM4", h)));
      const other = results.filter((r) => r.status === "rejected" && !(r.reason instanceof booking.BookingError));
      assert.deepEqual(other.map((r) => String((r as PromiseRejectedResult).reason)), []);
      assert.equal((await activeHolds(userA)).length, 1, `סבב ${round}`);
    }
  });

  test("מקביליות: החלפת שמירה מול פתיחת תשלום עליה, לעולם לא תשלום פתוח על שמירה ששוחררה", async () => {
    for (let round = 0; round < 10; round++) {
      await wipe();
      provider = newProvider();
      const h = await hold(userA, "ROOM3", 10);
      const [pay, move] = await Promise.allSettled([
        svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider }),
        hold(userA, "ROOM4", 11),
      ]);
      const old = await apptOf(h.id);
      const open = await prisma.payment.count({ where: { appointmentId: h.id, status: "PENDING" } });
      if (old.status === "CANCELLED") assert.equal(open, 0, `סבב ${round}: ${pay.status}/${move.status}`);
      else assert.equal(open, 1, `סבב ${round}: ${pay.status}/${move.status}`);
      assert.equal((await activeHolds(userA)).length, 1);
    }
  });

  test("מקביליות: החלפת שמירה מול אישורה מהיתרה, בלי ניכוי על הזמנה ששוחררה", async () => {
    for (let round = 0; round < 10; round++) {
      await wipe();
      const pack = await prisma.hoursPackage.create({
        data: { userId: userA, hours: 5, pricePaidAgorot: 30000, minutesTotal: 300, minutesRemaining: 300, expiresAt: new Date(Date.now() + 300 * 24 * 60 * MIN) },
      });
      const h = await hold(userA, "ROOM3", 10);
      await Promise.allSettled([svc.confirmBookingFromBalance({ appointmentId: h.id, userId: userA, provider }), hold(userA, "ROOM4", 11)]);
      const old = await apptOf(h.id);
      const left = (await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pack.id } })).minutesRemaining;
      assert.ok(old.status === "CONFIRMED" || old.status === "CANCELLED", old.status);
      assert.equal(left, old.status === "CONFIRMED" ? 240 : 300, `סבב ${round}`);
    }
  });

  test("החזקת מנהל אינה השמירה של הלקוח: לא משוחררת ועדיין חוסמת; שמירה שפגה אינה נספרת", async () => {
    const admin = await svc.holdRoom({ userId: userA, roomKey: "ROOM3", ...slot(10), source: "ADMIN" });
    await assert.rejects(() => hold(userA, "ROOM3", 10), { code: "ROOM_TAKEN" });
    await hold(userA, "ROOM4", 11);
    assert.equal((await apptOf(admin.id)).status, "PENDING_PAYMENT");

    const after = new Date(Date.now() + 11 * MIN);
    assert.equal(await booking.findOwnHold(userA, after), null);
    const fresh = await hold(userA, "ROOM4", 11, { now: after });
    assert.equal(fresh.resumed, false);
  });

  test("הזמנה ישירה (בלי תשלום) לשעה השמורה שלי מצליחה ומשחררת את השמירה, פעם אחת בלבד", async () => {
    const h = await hold(userA, "ROOM3", 10);
    const direct = await booking.createAppointment({ userId: userA, roomKey: "ROOM3", ...slot(10), source: "WEB" });
    assert.equal(direct.status, "CONFIRMED");
    assert.equal((await apptOf(h.id)).status, "CANCELLED");
    await assert.rejects(() => booking.createAppointment({ userId: userA, roomKey: "ROOM3", ...slot(10), source: "WEB" }), { code: "ROOM_TAKEN" });
  });

  test("בחירה אוטומטית: בשעה השמורה מוצעת הקליניקה השמורה, ובשעה אחרת השמירה שלי אינה תפוסה", async () => {
    const { findAutoClinic } = await import("@/lib/auto-clinic");
    await hold(userA, "ROOM3", 10);
    assert.equal(await findAutoClinic({ userId: userA, ...slot(10) }), "ROOM3");
    assert.notEqual(await findAutoClinic({ userId: userB, ...slot(10) }), "ROOM3");
  });

  test("נתיבי האתר: התפוסה מסתירה את השמירה שלי בלבד, ו-GET holds מחזיר אותה", async () => {
    const { GET: day } = await import("@/app/api/appointments/day/route");
    const h = await hold(userA, "ROOM3", 10);
    const date = new Date(mondayMs).toISOString().slice(0, 10);
    const busy = async () => (await (await day(new Request(`http://x/api/appointments/day?date=${date}&roomKey=ROOM3`))).json()).length;
    session = null;
    assert.equal(await busy(), 1);
    session = { user: { id: userB } };
    assert.equal(await busy(), 1);
    session = { user: { id: userA } };
    assert.equal(await busy(), 0);
    const held = await booking.findOwnHold(userA);
    assert.equal(held!.id, h.id);
    assert.equal(held!.paymentOpen, false);
  });

  // ───────────── תשלום ואישור ─────────────

  test("תשלום מוצלח מאשר את ההזמנה רק אחרי אימות מהספק, והחדר נשאר חסום", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    assert.equal(started.amountAgorot, 7500);

    // עד שהספק לא אישר, אין אישור (גם אם קוראים לאימות שוב ושוב)
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "PENDING");
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");

    await provider.completeCheckout(started.providerPaymentId, "success");
    const res = await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    assert.equal(res.outcome, "CONFIRMED");

    const appt = await apptOf(h.id);
    assert.equal(appt.status, "CONFIRMED");
    assert.equal(appt.paymentStatus, "PAID");
    assert.equal(appt.holdExpiresAt, null);
    const pay = await payOf(started.paymentId);
    assert.equal(pay.status, "SUCCEEDED");
    assert.ok(pay.paidAt);
    assert.equal(pay.environment, "SANDBOX");

    await assert.rejects(() => hold(userB, "ROOM3", 10), booking.BookingError);
    // אימות חוזר אידמפוטנטי
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "ALREADY_CONFIRMED");
  });

  test("תשלום שנכשל: ההזמנה לא מאושרת, ההחזקה נשארת, וניסיון חוזר מתאפשר", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "failure");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "PAYMENT_FAILED");
    assert.equal((await payOf(started.paymentId)).status, "FAILED");
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");

    const retry = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    assert.notEqual(retry.paymentId, started.paymentId);
    assert.notEqual(retry.providerPaymentId, started.providerPaymentId);
    await provider.completeCheckout(retry.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: retry.paymentId, provider })).outcome, "CONFIRMED");
  });

  test("תשלום שבוטל לא מאשר הזמנה", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.cancelPayment(started.providerPaymentId);
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "PAYMENT_CANCELLED");
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");
  });

  test("ספק שלא יכול לבטל עמוד תשלום פתוח (כמו Grow, בלי API ביטול תהליך): הצלחה מאוחרת אחרי שההחזקה פקעה ובוטלה מקומית לא נבלעת - מוחזרת ולא מאשרת הזמנה שכבר שוחררה", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    const afterExpiry = new Date(Date.now() + 11 * MIN);

    // מדמה את הניקוי התקופתי האמיתי של החזקות שפגו (expireStaleHolds): ההזמנה משתחררת (CANCELLED, לא
    // PENDING_PAYMENT) והתשלום הממתין מבוטל מקומית אצלנו - בלי קשר למה שבאמת קורה בעמוד הפתוח אצל הספק.
    await svc.expireStaleHolds({ provider, now: afterExpiry });
    assert.equal((await apptOf(h.id)).status, "CANCELLED");
    assert.equal((await payOf(started.paymentId)).status, "CANCELLED");

    // ה-Mock עצמו לא יכול לדמות "הצלחה אחרי ביטול" (ה-cancelPayment האמיתי שלו קבע את מצבו הפנימי ל-CANCELLED
    // סופית, וגם refund מולו ידחה תשלום שאצלו "לא הצליח"). במקום לעוות את מצב ה-Mock, מדמים ספק מינימלי משלנו:
    // בדיוק כמו Grow, שה-checkout שלו עדיין פתוח ברקע ומדווח בדיעבד שהתשלום בפועל הצליח, וגם ניתן להחזירו.
    const lateSuccessProvider: PaymentProvider = {
      name: provider.name,
      environment: provider.environment,
      createPaymentRequest: (i) => provider.createPaymentRequest(i),
      cancelPayment: (id) => provider.cancelPayment(id),
      parseWebhook: (i) => provider.parseWebhook(i),
      getPaymentStatus: async (id) => ({ ...(await provider.getPaymentStatus(id)), status: "SUCCEEDED", refundedAgorot: 0 }),
      refund: async (input) => ({ providerRefundId: `late-success-refund:${input.providerPaymentId}`, status: "SUCCEEDED", amountAgorot: input.amountAgorot ?? 0 }),
    };

    const res = await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider: lateSuccessProvider, now: afterExpiry });
    assert.equal(res.outcome, "LATE_REFUNDED");
    assert.equal((await payOf(started.paymentId)).status, "SUCCEEDED");
    assert.equal((await apptOf(h.id)).status, "CANCELLED"); // לא אושרה הזמנה שכבר שוחררה, ולא "נפתחה" שוב

    const refunds = await prisma.refund.findMany({ where: { paymentId: started.paymentId } });
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].status, "SUCCEEDED");
    assert.equal(refunds[0].amountAgorot, started.amountAgorot);

    // אימות חוזר אידמפוטנטי: לא מחזיר פעמיים
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider: lateSuccessProvider, now: afterExpiry })).outcome, "LATE_REFUNDED");
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 1);

    // והחדר פנוי למשתמש אחר (ההזמנה אכן שוחררה, לא רק "סומנה" כמבוטלת תוך השארת המשמרת תפוסה)
    await hold(userB, "ROOM3", 10, { now: afterExpiry });
  });

  test("תשלום שהגיע אחרי פקיעת ההחזקה: לא מאשר הזמנה, מוחזר במלואו, והחדר פנוי", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");

    const afterExpiry = new Date(Date.now() + 11 * MIN);
    const res = await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider, now: afterExpiry });
    assert.equal(res.outcome, "LATE_REFUNDED");

    assert.equal((await apptOf(h.id)).status, "CANCELLED");
    assert.equal((await apptOf(h.id)).paymentStatus, "REFUNDED");
    const refunds = await prisma.refund.findMany({ where: { paymentId: started.paymentId } });
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].status, "SUCCEEDED");
    assert.equal(refunds[0].amountAgorot, 7500);
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 7500);

    // הפעלה חוזרת לא מחזירה פעמיים
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider, now: afterExpiry })).outcome, "LATE_REFUNDED");
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 1);
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 7500);

    // והחדר פנוי למשתמש אחר
    await hold(userB, "ROOM3", 10);
  });

  test("תשלום מאוחר שמגיע אחרי שהחדר נתפס ע\"י אחר: ההזמנה של האחר נשמרת והלקוח מקבל החזר", async () => {
    const { started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    const later = new Date(Date.now() + 11 * MIN);
    const other = await hold(userB, "ROOM3", 10, { now: later });
    await prisma.appointment.update({ where: { id: other.id }, data: { status: "CONFIRMED", holdExpiresAt: null } });

    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider, now: later })).outcome, "LATE_REFUNDED");
    assert.equal((await apptOf(other.id)).status, "CONFIRMED");
    assert.equal(await prisma.appointment.count({ where: { status: "CONFIRMED" } }), 1);
  });

  // ───────────── Webhook, כפילויות והפעלה מחדש ─────────────

  test("webhook: כפילות מזוהה, והזמנה מאושרת פעם אחת (כולל משלוחים מקבילים)", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    const signed = provider.buildWebhook({ eventId: "evt_dup", type: "payment.updated", providerPaymentId: started.providerPaymentId });

    const results = await Promise.all(Array.from({ length: 5 }, () => svc.handlePaymentWebhook({ provider, ...signed })));
    assert.ok(results.some((r) => r.outcome === "PROCESSED"));
    assert.ok(results.every((r) => r.outcome === "PROCESSED" || r.outcome === "DUPLICATE"));
    assert.equal(await prisma.webhookEvent.count({ where: { eventId: "evt_dup" } }), 1);
    assert.equal((await apptOf(h.id)).status, "CONFIRMED");
    assert.equal(await prisma.payment.count({ where: { status: "SUCCEEDED" } }), 1);

    assert.equal((await svc.handlePaymentWebhook({ provider, ...signed })).outcome, "DUPLICATE");
  });

  test("webhook: חתימה שגויה נדחית ולא משנה כלום; אירוע לתשלום לא מוכר נדחה לטיפול מאוחר", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    const signed = provider.buildWebhook({ eventId: "evt_x", type: "payment.updated", providerPaymentId: started.providerPaymentId });

    await assert.rejects(
      () => svc.handlePaymentWebhook({ provider, rawBody: signed.rawBody, headers: { "x-mock-signature": "00" } }),
      WebhookVerificationError
    );
    const forged = new MockPaymentProvider("attacker-secret-0123456789").buildWebhook({
      eventId: "evt_forged",
      type: "payment.updated",
      providerPaymentId: started.providerPaymentId,
    });
    await assert.rejects(() => svc.handlePaymentWebhook({ provider, ...forged }), WebhookVerificationError);
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT", "אירוע לא מאומת לא מאשר הזמנה");
    assert.equal(await prisma.webhookEvent.count({}), 0);

    const unknown = provider.buildWebhook({ eventId: "evt_unknown", type: "payment.updated", providerPaymentId: "mock_pay_nope" });
    assert.equal((await svc.handlePaymentWebhook({ provider, ...unknown })).outcome, "DEFERRED");
    assert.equal((await prisma.webhookEvent.findFirstOrThrow({ where: { eventId: "evt_unknown" } })).processedAt, null);
  });

  test("webhook אמיתי (חתום) על תשלום שעדיין ממתין אצל הספק לא מאשר הזמנה: הסטטוס נשלף מחדש", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    const signed = provider.buildWebhook({ eventId: "evt_early", type: "payment.updated", providerPaymentId: started.providerPaymentId });
    const res = await svc.handlePaymentWebhook({ provider, ...signed });
    assert.equal(res.finalize?.outcome, "PENDING");
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");
  });

  test("לחיצה כפולה על תשלום: תשלום ממתין אחד בלבד אצלנו ואצל הספק", async () => {
    const h = await hold(userA, "ROOM3", 10);
    const results = await Promise.all(
      Array.from({ length: 8 }, () => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider }))
    );
    assert.equal(new Set(results.map((r) => r.paymentId)).size, 1);
    assert.equal(new Set(results.map((r) => r.providerPaymentId)).size, 1);
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id } }), 1);
    assert.equal(await prisma.mockProviderRecord.count({ where: { key: { startsWith: "pay:" } } }), 1);
  });

  test("הפעלה מחדש באמצע תשלום: מצב התשלום והספק נשמרים ב-PostgreSQL, לא בזיכרון התהליך", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);

    // "השרת קם מחדש": מופע ספק חדש לגמרי ואחסון חדש, בלי שום מצב בזיכרון
    const afterRestart1 = newProvider();
    await afterRestart1.completeCheckout(started.providerPaymentId, "success");
    const afterRestart2 = newProvider();
    const res = await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider: afterRestart2 });
    assert.equal(res.outcome, "CONFIRMED");
    assert.equal((await apptOf(h.id)).status, "CONFIRMED");

    // וגם בקשת התשלום החוזרת (אותו מפתח) אחרי הפעלה מחדש מחזירה את אותו תשלום אצל הספק
    const h2 = await hold(userB, "ROOM4", 10);
    const s1 = await svc.startBookingPayment({ appointmentId: h2.id, userId: userB, provider });
    const s2 = await svc.startBookingPayment({ appointmentId: h2.id, userId: userB, provider: newProvider() });
    assert.equal(s1.providerPaymentId, s2.providerPaymentId);
  });

  test("כישלון זמני בין אישור הספק לעדכון ההזמנה: שום דבר לא אבד, וניסיון חוזר/reconcile משלים", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");

    await assert.rejects(
      () => svc.finalizeBookingPayment({ paymentId: started.paymentId, provider, beforeApply: async () => { throw new Error("db blip"); } }),
      /db blip/
    );
    assert.equal((await payOf(started.paymentId)).status, "PENDING");
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");

    const rec = await svc.reconcilePendingPayments({ provider, olderThanMs: 0 });
    assert.deepEqual(rec.errors, []);
    assert.equal(rec.results[0].outcome, "CONFIRMED");
    assert.equal((await apptOf(h.id)).status, "CONFIRMED");
  });

  test("reconcile משחזר תשלום שקרס לפני שמירת מזהה הספק", async () => {
    const h = await hold(userA, "ROOM3", 10);
    const pay = await prisma.payment.create({
      data: {
        userId: userA, appointmentId: h.id, purpose: "BOOKING", amountAgorot: 7500, status: "PENDING",
        environment: "SANDBOX", provider: "mock", idempotencyKey: `booking:${h.id}:1`,
      },
    });
    const rec = await svc.reconcilePendingPayments({ provider, olderThanMs: 0 });
    assert.deepEqual(rec.errors, []);
    const fixed = await payOf(pay.id);
    assert.ok(fixed.providerPaymentId);
    await provider.completeCheckout(fixed.providerPaymentId!, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: pay.id, provider })).outcome, "CONFIRMED");
  });

  // ───────────── הרשאות ועקיפות ─────────────

  test("משתמש אחר לא יכול לשלם, לאשר או לבטל הזמנה שאינה שלו; לא-מנהל לא מאשר החזר", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await assert.rejects(() => svc.startBookingPayment({ appointmentId: h.id, userId: userB, provider }), { code: "NOT_FOUND" });
    await assert.rejects(
      () => svc.cancelBooking({ appointmentId: h.id, requester: { id: userB, role: "CLIENT" }, provider }),
      { code: "NOT_FOUND" }
    );
    await assert.rejects(() => svc.approveCancellationRefund({ appointmentId: h.id, adminId: userB, provider }), { code: "FORBIDDEN" });
    await assert.rejects(() => svc.createAdminBookingWithDebt({ adminId: userB, userId: userB, roomKey: "ROOM4", ...slot(10) }), { code: "FORBIDDEN" });
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");
    assert.equal((await payOf(started.paymentId)).status, "PENDING");
  });

  test("אי אפשר לעקוף את התשלום: סכום שונה, סביבה שונה, ותשלום כפול מוצלח נחסמים", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");

    // הסכום ששמרנו אצלנו שונה ממה שהספק גבה: לא מאשרים
    await prisma.payment.update({ where: { id: started.paymentId }, data: { amountAgorot: 100 } });
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "AMOUNT_MISMATCH");
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");
    await prisma.payment.update({ where: { id: started.paymentId }, data: { amountAgorot: 7500 } });

    // תשלום sandbox לא נפתר מול ספק שאינו sandbox
    await prisma.payment.update({ where: { id: started.paymentId }, data: { environment: "LIVE" } });
    await assert.rejects(() => svc.finalizeBookingPayment({ paymentId: started.paymentId, provider }), { code: "INVALID" });
    await prisma.payment.update({ where: { id: started.paymentId }, data: { environment: "SANDBOX" } });

    // תשלום של הזמנה אחרת (אותו סכום) לא מאשר הזמנה זו
    const other = await holdAndStart(userB, "ROOM4", 10);
    await prisma.payment.update({ where: { id: started.paymentId }, data: { providerPaymentId: other.started.providerPaymentId } }).catch(() => undefined);
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT", "ללא תשלום מוצלח אצל הספק אין אישור");
    await prisma.payment.update({ where: { id: started.paymentId }, data: { providerPaymentId: started.providerPaymentId } });

    // האילוצים במסד: לא ניתן ליצור תשלום הזמנה שני ממתין/מוצלח לאותה הזמנה
    await assert.rejects(
      () => prisma.payment.create({
        data: { userId: userA, appointmentId: h.id, purpose: "BOOKING", amountAgorot: 7500, status: "PENDING", environment: "SANDBOX", provider: "mock", idempotencyKey: "dup-pending" },
      }),
      /Unique|unique/
    );
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");
    await assert.rejects(
      () => prisma.payment.create({
        data: { userId: userA, appointmentId: h.id, purpose: "BOOKING", amountAgorot: 7500, status: "SUCCEEDED", environment: "SANDBOX", provider: "mock", idempotencyKey: "dup-success" },
      }),
      /Unique|unique/
    );
  });

  test("הזמנה בתשלום לא מבוטלת במסלול הישן (שיאבד תשלום), רק דרך ביטול עם החזר", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    await assert.rejects(() => booking.cancelAppointment(h.id, { id: userA, role: "CLIENT" }), /החזר/);
    assert.equal((await apptOf(h.id)).status, "CONFIRMED");
  });

  // ───────────── הזמנת מנהל ─────────────

  test("הזמנת מנהל ללא תשלום: מאושרת מיד, חוב פתוח רשום, הלקוח לא נחסם, וההתנגשויות נאכפות", async () => {
    const res = await svc.createAdminBookingWithDebt({
      adminId, userId: userA, roomKey: "ROOM3", ...slot(10), reason: "הסכמה טלפונית",
    });
    assert.equal(res.appointment.status, "CONFIRMED");
    assert.equal(res.appointment.paymentStatus, "DEBT");
    assert.equal(res.appointment.source, "ADMIN");
    assert.equal(res.debt?.amountAgorot, 7500);
    assert.equal(res.debt?.status, "OPEN");
    assert.equal(res.debt?.createdById, adminId);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userA } })).status, "APPROVED");

    await assert.rejects(() => svc.createAdminBookingWithDebt({ adminId, userId: userB, roomKey: "ROOM3", ...slot(10) }), booking.BookingError);
    await assert.rejects(() => hold(userB, "ROOM3", 10), booking.BookingError);
    assert.equal(await prisma.debt.count({}), 1);
    // חוב פתוח לא חוסם הזמנות נוספות של הלקוח
    await hold(userA, "ROOM4", 10);
  });

  test("מקביליות: מנהל מול לקוח על אותו חדר, בדיוק אחד מצליח", async () => {
    for (let round = 0; round < 8; round++) {
      await wipe();
      const results = await Promise.allSettled([
        svc.createAdminBookingWithDebt({ adminId, userId: userA, roomKey: "ROOM3", ...slot(10) }),
        svc.holdRoom({ userId: userB, roomKey: "ROOM3", ...slot(10), source: "WEB" }),
        svc.createAdminBookingWithDebt({ adminId, userId: userB, roomKey: "ROOM3", ...slot(10) }),
      ]);
      assert.equal(results.filter((r) => r.status === "rejected" && !(r.reason instanceof booking.BookingError)).length, 0);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, `סבב ${round}`);
      const blocking = await prisma.appointment.count({ where: booking.blockingAppointmentWhere(new Date()) });
      assert.equal(blocking, 1);
    }
  });

  // ───────────── ביטולים והחזרים ─────────────

  async function paidBooking(hour: number) {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", hour);
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    return { h, started };
  }

  test("ביטול 24 שעות ומעלה לפני ההתחלה מזכה בהחזר מלא (כולל בדיוק 24 שעות)", async () => {
    const { h, started } = await paidBooking(10);
    const exactly24h = new Date(h.startTime.getTime() - 24 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: exactly24h });
    assert.equal(res.outcome, "REFUNDED");
    const appt = await apptOf(h.id);
    assert.equal(appt.status, "CANCELLED");
    assert.equal(appt.paymentStatus, "REFUNDED");
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 7500);
    assert.equal((await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider })).outcome, "ALREADY_CANCELLED");
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 1);
  });

  test("ביטול בפחות מ-24 שעות: בלי החזר אוטומטי; אישור מנהל מחזיר פעם אחת בלבד", async () => {
    const { h, started } = await paidBooking(10);
    const within = new Date(h.startTime.getTime() - 23 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: within });
    assert.equal(res.outcome, "CANCELLED_NO_REFUND");
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 0);
    assert.equal((await apptOf(h.id)).paymentStatus, "PAID");

    const approved = await svc.approveCancellationRefund({ appointmentId: h.id, adminId, provider });
    assert.equal(approved.refund?.status, "SUCCEEDED");
    await svc.approveCancellationRefund({ appointmentId: h.id, adminId, provider });
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 1);
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 7500);
    assert.equal((await apptOf(h.id)).paymentStatus, "REFUNDED");
  });

  test("מנהל מבטל ללא הגבלה ואישור מנהל לא קורה אוטומטית; הזמנה שלא שולמה מבוטלת בלי החזר", async () => {
    const res = await svc.createAdminBookingWithDebt({ adminId, userId: userA, roomKey: "ROOM3", ...slot(10) });
    const out = await svc.cancelBooking({ appointmentId: res.appointment.id, requester: { id: adminId, role: "ADMIN" }, provider });
    assert.equal(out.outcome, "CANCELLED_NO_PAYMENT");
  });

  test("ביטול החזקה מבטל את התשלום הממתין אצל הספק; תשלום אחריו לא אפשרי", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider });
    assert.equal(res.outcome, "HOLD_CANCELLED");
    assert.equal((await payOf(started.paymentId)).status, "CANCELLED");
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).status, "CANCELLED");
    await assert.rejects(() => provider.completeCheckout(started.providerPaymentId, "success"));
    await hold(userB, "ROOM3", 10);
  });

  test("expireStaleHolds: מבטל החזקות שפגו ותשלומים ממתינים; תשלום שכבר הצליח מוחזר", async () => {
    const a = await holdAndStart(userA, "ROOM3", 10);
    const b = await holdAndStart(userB, "ROOM4", 10);
    await provider.completeCheckout(b.started.providerPaymentId, "success"); // הצליח אך לא אומת עדיין
    const live = await extraHold(userA, "ROOM3", 11); // לא פגה
    await prisma.appointment.updateMany({
      where: { id: { in: [a.hold.id, b.hold.id] } },
      data: { holdExpiresAt: new Date(Date.now() - 1000) },
    });

    const res = await svc.expireStaleHolds({ provider });
    assert.equal(res.expired, 2);
    assert.equal((await apptOf(a.hold.id)).status, "CANCELLED");
    assert.equal((await payOf(a.started.paymentId)).status, "CANCELLED");
    assert.equal((await apptOf(live.id)).status, "PENDING_PAYMENT");

    assert.equal((await payOf(b.started.paymentId)).status, "SUCCEEDED");
    assert.equal((await apptOf(b.hold.id)).status, "CANCELLED");
    assert.equal((await provider.getPaymentStatus(b.started.providerPaymentId)).refundedAgorot, 7500);

    assert.equal((await svc.expireStaleHolds({ provider })).expired, 0);
  });

  // ───────────── רגרסיה: המסלול הקיים ─────────────

  test("רגרסיה: createAppointment ממשיך לאשר מיד, בלי החזקה ובלי תשלום", async () => {
    const appt = await booking.createAppointment({ userId: userA, roomKey: "ROOM3", ...slot(10), source: "WEB" });
    assert.equal(appt.status, "CONFIRMED");
    assert.equal(appt.paymentStatus, "NOT_REQUIRED");
    assert.equal(appt.holdExpiresAt, null);
    assert.equal(await prisma.payment.count({}), 0);
    await assert.rejects(() => hold(userB, "ROOM3", 10), booking.BookingError);
    const cancelled = await booking.cancelAppointment(appt.id, { id: userA, role: "CLIENT" });
    assert.equal(cancelled.status, "CANCELLED");
    await hold(userB, "ROOM3", 10);
  });

  // ───────────── הנחת 25% להזמנה ראשונה בכסף ─────────────

  test("משתמש זכאי בהזמנה ראשונה: 25% הנחה (75 ₪ -> 56.25 ₪), והמחיר שמוצג זהה למחיר שמחויב ושנשמר במסד", async () => {
    const u = await mkEligibleUser();
    const { hold: h, started } = await holdAndStart(u, "ROOM3", 10);
    assert.equal(started.amountAgorot, 5625, "56.25 ₪ אחרי 25% הנחה מ-75 ₪");
    assert.equal((await payOf(started.paymentId)).discountAgorot, 1875);

    await provider.completeCheckout(started.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");

    const appt = await apptOf(h.id);
    assert.equal(appt.paidCashAgorot, 5625, "הסכום שנשמר בהזמנה תואם למה שחויב בפועל");
    assert.equal((await userOf(u)).trialDiscountUsedAt !== null, true, "ההטבה נרשמה כמנוצלת רק לאחר אישור בפועל");
  });

  test("משתמש שכבר ניצל את ההטבה לא מקבל אותה שוב", async () => {
    const u = await mkEligibleUser();
    const first = await holdAndStart(u, "ROOM3", 10);
    assert.equal(first.started.amountAgorot, 5625);
    await provider.completeCheckout(first.started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: first.started.paymentId, provider });

    const second = await holdAndStart(u, "ROOM4", 11);
    assert.equal(second.started.amountAgorot, 7500, "ההזמנה השנייה במחיר מלא");
    assert.equal((await payOf(second.started.paymentId)).discountAgorot, 0);
  });

  test("הזמנה קודמת שבוטלה (לפני תשלום) לא צורכת את ההטבה: הניסיון הבא עדיין זכאי", async () => {
    const u = await mkEligibleUser();
    const h1 = await hold(u, "ROOM3", 10);
    await svc.cancelBooking({ appointmentId: h1.id, requester: { id: u, role: "CLIENT" }, provider });

    const { started } = await holdAndStart(u, "ROOM4", 10);
    assert.equal(started.amountAgorot, 5625, "ביטול לפני תשלום לא איבד את ההטבה");
  });

  test("תשלום שנכשל לא צורך את ההטבה: ניסיון חוזר עדיין מקבל 25% הנחה", async () => {
    const u = await mkEligibleUser();
    const { hold: h, started } = await holdAndStart(u, "ROOM3", 10);
    assert.equal(started.amountAgorot, 5625);
    await provider.completeCheckout(started.providerPaymentId, "failure");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "PAYMENT_FAILED");
    assert.equal((await userOf(u)).trialDiscountUsedAt, null, "כישלון תשלום לא מסמן ניצול");

    const retry = await svc.startBookingPayment({ appointmentId: h.id, userId: u, provider });
    assert.equal(retry.amountAgorot, 5625, "הניסיון החוזר עדיין זכאי להנחה");
    await provider.completeCheckout(retry.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: retry.paymentId, provider })).outcome, "CONFIRMED");
    assert.equal((await userOf(u)).trialDiscountUsedAt !== null, true);
  });

  test("Checkout נפתח ולא הושלם (ההחזקה פגה): ההטבה משתחררת ונשארת זמינה", async () => {
    const u = await mkEligibleUser();
    const { hold: h, started } = await holdAndStart(u, "ROOM3", 10);
    assert.equal(started.amountAgorot, 5625);
    // פקיעת ההחזקה והרצת הניקוי (כמו expireStaleHolds בפועל), בלי שהתשלום אושר
    await prisma.appointment.update({ where: { id: h.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await svc.expireStaleHolds({ provider });
    assert.equal((await payOf(started.paymentId)).status, "CANCELLED");
    assert.equal((await userOf(u)).trialDiscountUsedAt, null, "נטישת Checkout לא צורכת את ההטבה");

    const { started: again } = await holdAndStart(u, "ROOM4", 10);
    assert.equal(again.amountAgorot, 5625, "ההטבה עדיין זמינה בהזמנה הבאה");
  });

  test("תשלום שהצליח אך הגיע אחרי פקיעת ההחזקה (LATE_REFUNDED): ההטבה לא נצרכת, הכסף חוזר במלואו", async () => {
    const u = await mkEligibleUser();
    const { started } = await holdAndStart(u, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    const afterExpiry = new Date(Date.now() + 11 * MIN);
    const res = await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider, now: afterExpiry });
    assert.equal(res.outcome, "LATE_REFUNDED");
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 5625, "ההחזר המלא הוא הסכום המוזל שחויב בפועל");
    assert.equal((await userOf(u)).trialDiscountUsedAt, null, "הזמנה שלא אושרה בפועל לא צורכת את ההטבה");

    const { started: again } = await holdAndStart(u, "ROOM4", 10);
    assert.equal(again.amountAgorot, 5625, "ההטבה עדיין זמינה");
  });

  test("שתי הזמנות מקבילות של אותו משתמש: רק אחת מקבלת את ההנחה, לעולם לא שתיהן", async () => {
    for (let round = 0; round < 8; round++) {
      await wipe();
      const u = await mkEligibleUser();
      const h1 = await hold(u, "ROOM3", 10);
      const h2 = await extraHold(u, "ROOM4", 10);
      const [s1, s2] = await Promise.all([
        svc.startBookingPayment({ appointmentId: h1.id, userId: u, provider }),
        svc.startBookingPayment({ appointmentId: h2.id, userId: u, provider }),
      ]);
      const amounts = [s1.amountAgorot, s2.amountAgorot].sort((a, b) => a - b);
      assert.deepEqual(amounts, [5625, 7500], `סבב ${round}: בדיוק הזמנה אחת מוזלת`);
    }
  });

  test("תשלום מיתרת שעות (ללא כסף כלל): אין הנחה, ואינה צורכת את ההטבה", async () => {
    const u = await mkEligibleUser();
    const pkg = await prisma.hoursPackage.create({
      data: { userId: u, hours: 5, minutesTotal: 300, minutesRemaining: 300, pricePaidAgorot: 30000, purchasedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    });
    const h = await hold(u, "ROOM3", 10);
    const res = await svc.confirmBookingFromBalance({ appointmentId: h.id, userId: u, provider });
    assert.equal(res.outcome, "CONFIRMED");
    assert.equal((await apptOf(h.id)).paidCashAgorot, 0);
    assert.equal((await userOf(u)).trialDiscountUsedAt, null, "תשלום מיתרה בלבד לא צורך את ההטבה (אין בו כסף להוזיל)");
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 240);

    // ובהזמנה הבאה בכסף (היתרה הנותרת מכסה אותה במלואה, ולכן מבקשים כאן במפורש לשלם בכסף), ההטבה עדיין זמינה
    const h2 = await hold(u, "ROOM4", 11);
    const started = await svc.startBookingPayment({ appointmentId: h2.id, userId: u, provider, useBalance: false });
    assert.equal(started.amountAgorot, 5625);
  });

  test("הזמנה משולבת (יתרה חלקית + כסף): אין הנחה על חלק הכסף", async () => {
    const u = await mkEligibleUser();
    await prisma.hoursPackage.create({
      data: { userId: u, hours: 5, minutesTotal: 300, minutesRemaining: 45, pricePaidAgorot: 30000, purchasedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    });
    const { started } = await holdAndStart(u, "ROOM3", 10); // שעה אחת: 45 דק' מהיתרה + 15 דק' בכסף
    assert.equal(started.packageMinutes, 45);
    assert.equal(started.amountAgorot, 1875, "15 דק' במחיר מלא, בלי הנחה, כי ההזמנה משולבת עם יתרה");
    assert.equal((await userOf(u)).trialDiscountUsedAt, null);
  });

  test("הזמנה דרך ממשק מנהל (חוב, בלי תשלום מיידי): לא מקבלת הנחה, וההטבה נשארת זמינה ללקוח", async () => {
    const u = await mkEligibleUser();
    const res = await svc.createAdminBookingWithDebt({ adminId, userId: u, roomKey: "ROOM3", ...slot(10) });
    assert.equal(res.debt?.amountAgorot, 7500, "חוב במחיר מלא — הזמנת מנהל אינה מסלול ההטבה");
    assert.equal((await userOf(u)).trialDiscountUsedAt, null, "לא נצרכה ההטבה");

    // ובהזמנה הבאה שהלקוח עצמו משלם עליה בכסף, ההטבה עדיין זמינה
    const { started } = await holdAndStart(u, "ROOM4", 10);
    assert.equal(started.amountAgorot, 5625);
  });

  test("ביטול הזמנה מאושרת שכבר ניצלה את ההטבה לא מחזיר אותה (הניצול סופי)", async () => {
    const u = await mkEligibleUser();
    const { hold: h, started } = await holdAndStart(u, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    assert.ok((await userOf(u)).trialDiscountUsedAt);

    const exactly24h = new Date(h.startTime.getTime() - 24 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: u, role: "CLIENT" }, provider, now: exactly24h });
    assert.equal(res.outcome, "REFUNDED");
    assert.ok((await userOf(u)).trialDiscountUsedAt, "ביטול מאוחר יותר לא מחזיר הטבה שכבר נוצלה בהזמנה שאושרה");

    const { started: again } = await holdAndStart(u, "ROOM4", 11);
    assert.equal(again.amountAgorot, 7500, "אין הנחה שנייה");
  });

  // ───────────── תשלום מקוון להזמנה (Make): תשלום מאוחר, קישור ישן, החזרים ידניים והתאוששות ─────────────

  /** ספק כמו Make: אימות וסטטוס עובדים, אבל אין API להחזר (refund זורק) */
  function makeLikeProvider(base: PaymentProvider): PaymentProvider {
    return {
      name: base.name,
      environment: base.environment,
      createPaymentRequest: (i) => base.createPaymentRequest(i),
      cancelPayment: (id) => base.cancelPayment(id),
      parseWebhook: (i) => base.parseWebhook(i),
      getPaymentStatus: (id) => base.getPaymentStatus(id),
      refund: async () => {
        throw new Error("החזר אינו נתמך דרך Make");
      },
    };
  }

  /** ספק כמו Grow: עמוד התשלום נשאר פתוח אחרי ביטול מקומי, ולכן אימות מדווח בדיעבד שהתשלום הצליח (והחזר אפשרי) */
  function lateSuccessProvider(base: PaymentProvider): PaymentProvider {
    return {
      name: base.name,
      environment: base.environment,
      createPaymentRequest: (i) => base.createPaymentRequest(i),
      cancelPayment: (id) => base.cancelPayment(id),
      parseWebhook: (i) => base.parseWebhook(i),
      getPaymentStatus: async (id) => ({ ...(await base.getPaymentStatus(id)), status: "SUCCEEDED", refundedAgorot: 0 }),
      refund: async (input) => ({ providerRefundId: `late:${input.providerPaymentId}`, status: "SUCCEEDED", amountAgorot: input.amountAgorot ?? 0 }),
    };
  }

  test("תיאור העסקה ב-Grow כולל חדר, תאריך ושעות, בלי פרטי לקוח", async () => {
    const h = await hold(userA, "ROOM1_2", 10);
    const appt = await prisma.appointment.findUniqueOrThrow({ where: { id: h.id }, include: { room: true } });
    const text = svc.bookingPaymentDescription(appt);
    assert.match(text, /קפסולה 1\+2/);
    assert.doesNotMatch(text, /\(/);
    assert.match(text, /\d{2}\.\d{2}\.\d{4}/);
    assert.match(text, /\d{2}:\d{2}-\d{2}:\d{2}/);
    assert.doesNotMatch(text, /pay a|@/);
  });

  test("מחיר: קפסולה 1+2 כפולה, חדר סדנאות במחיר הנפרד שלו", async () => {
    const { getRegularPricing } = await import("@/lib/payments/pricing-db");
    const pricing = await getRegularPricing();
    const combined = await holdAndStart(userA, "ROOM1_2", 10);
    assert.equal(combined.started.amountAgorot, 2 * pricing.hourlyAgorot);
    const workshop = await holdAndStart(userB, "WORKSHOP", 10);
    assert.equal(workshop.started.amountAgorot, pricing.workshopHourlyAgorot);
  });

  test("ספק בלי API החזר: תשלום מאוחר אינו מאשר הזמנה, נוצרת רשומת החזר ממתינה אחת, ונרשמת התראה למנהל", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    const later = new Date(Date.now() + 11 * MIN);
    const makeLike = makeLikeProvider(provider);

    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider: makeLike, now: later })).outcome, "LATE_REFUND_FAILED");
    assert.equal((await apptOf(h.id)).status, "CANCELLED");
    assert.notEqual((await apptOf(h.id)).paymentStatus, "PAID");
    // ניסיון חוזר (למשל התראה חוזרת מ-Grow או ה-cron): אין רשומת החזר כפולה
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider: makeLike, now: later })).outcome, "LATE_REFUND_FAILED");
    const refunds = await prisma.refund.findMany({ where: { paymentId: started.paymentId } });
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].status, "PENDING");
    assert.equal(refunds[0].amountAgorot, started.amountAgorot);
    // ההתראה נרשמה (נשלחה, או ממתינה לשליחה חוזרת אם אין SMTP)
    assert.ok((await prisma.mockProviderRecord.count({ where: { key: { contains: `BOOKING_REFUND_NEEDED:${started.paymentId}` } } })) > 0);
    assert.equal(svc.isWebhookHandled("LATE_REFUND_FAILED"), true);
  });

  test("תשלום בקישור ישן להזמנה שכבר אושרה בתשלום אחר: מוחזר, וההזמנה המאושרת לא נפגעת", async () => {
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await provider.completeCheckout(started.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");

    // תשלום קודם (קישור ישן) שבוטל אצלנו, אך הלקוח שילם בו בכל זאת
    const oldReq = await provider.createPaymentRequest({
      amountAgorot: started.amountAgorot,
      currency: "ILS",
      description: "x",
      idempotencyKey: `booking:${h.id}:old`,
      customerRef: userA,
      metadata: { appointmentId: h.id },
    });
    const old = await prisma.payment.create({
      data: {
        userId: userA,
        appointmentId: h.id,
        purpose: "BOOKING",
        amountAgorot: started.amountAgorot,
        status: "CANCELLED",
        environment: "SANDBOX",
        provider: provider.name,
        providerPaymentId: oldReq.providerPaymentId,
        idempotencyKey: `booking:${h.id}:old`,
      },
    });

    assert.equal((await svc.finalizeBookingPayment({ paymentId: old.id, provider: lateSuccessProvider(provider) })).outcome, "LATE_REFUNDED");
    assert.equal((await payOf(old.id)).status, "CANCELLED", "אינדקס ייחודי: תשלום מוצלח אחד בלבד להזמנה, והכפול לא מסומן SUCCEEDED");
    assert.equal((await payOf(old.id)).failureCode, "duplicate_paid");
    // אימות חוזר: בלי החזר נוסף
    assert.equal((await svc.finalizeBookingPayment({ paymentId: old.id, provider: lateSuccessProvider(provider) })).outcome, "LATE_REFUNDED");
    const appt = await apptOf(h.id);
    assert.equal(appt.status, "CONFIRMED");
    assert.equal(appt.paymentStatus, "PAID", "החזר של התשלום הכפול אינו משנה את סטטוס התשלום של ההזמנה המאושרת");
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 0, "התשלום שאישר את ההזמנה לא מוחזר");
    assert.equal(await prisma.refund.count({ where: { paymentId: old.id } }), 1);
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "ALREADY_CONFIRMED");
  });

  test("expireStaleHolds משחרר את הנחת ההתנסות של ההזמנה שפקעה בלבד, גם בלי תשלום ממתין, ולא של הזמנה אחרת פעילה", async () => {
    const u = await mkEligibleUser();
    const expired = await hold(u, "ROOM3", 10);
    const live = await extraHold(u, "ROOM4", 10);
    await prisma.user.update({ where: { id: u }, data: { trialDiscountReservedAppointmentId: expired.id } });
    await prisma.appointment.update({ where: { id: expired.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await svc.expireStaleHolds({ provider });
    assert.equal((await userOf(u)).trialDiscountReservedAppointmentId, null);

    await prisma.user.update({ where: { id: u }, data: { trialDiscountReservedAppointmentId: live.id } });
    await svc.expireStaleHolds({ provider });
    assert.equal((await userOf(u)).trialDiscountReservedAppointmentId, live.id, "הזמנה פעילה שומרת את ההטבה");
  });

  test("תשלום מאוחר ללא webhook וללא חזרת הלקוח: ה-cron מוצא את התשלום שבוטל ומטפל בו, עם השהיה מדורגת", async () => {
    const { runPaymentRecovery } = await import("@/lib/payments/recovery");
    const { hold: h, started } = await holdAndStart(userA, "ROOM3", 10);
    await prisma.appointment.update({ where: { id: h.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    await svc.expireStaleHolds({ provider });
    assert.equal((await payOf(started.paymentId)).status, "CANCELLED");

    // הלקוח משלם בקישור הפתוח אחרי הפקיעה (Grow לא מבטל קישור); אין webhook ואין חזרה לאתר
    const grow = lateSuccessProvider(provider);
    const later = new Date(Date.now() + 15 * MIN);
    const run = await runPaymentRecovery({ provider: grow, now: later });
    assert.equal(run.outcomes.LATE_REFUNDED, 1);
    assert.equal((await payOf(started.paymentId)).status, "SUCCEEDED");
    assert.equal((await apptOf(h.id)).status, "CANCELLED");
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 1);

    // ריצה נוספת מיד: אין פנייה נוספת לתשלום (השהיה), ואין החזר כפול
    const again = await runPaymentRecovery({ provider: grow, now: new Date(later.getTime() + MIN) });
    assert.equal(again.checked, 0);
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 1);
  });

  test("ביטול מוקדם בספק בלי API החזר: החזר ממתין; ביטול מאוחר של הזמנה ששולמה לא יוצר חוב נוסף", async () => {
    const makeLike = makeLikeProvider(provider);
    const early = await paidBooking(10);
    const res = await svc.cancelBooking({
      appointmentId: early.h.id,
      requester: { id: userA, role: "CLIENT" },
      provider: makeLike,
      now: new Date(early.h.startTime.getTime() - 48 * 3600_000),
    });
    assert.equal(res.outcome, "CANCELLED_REFUND_PENDING");
    const statuses = (await prisma.refund.findMany({ where: { paymentId: early.started.paymentId } })).map((r) => r.status);
    assert.deepEqual(statuses, ["PENDING"]);

    const late = await paidBooking(12);
    const res2 = await svc.cancelBooking({
      appointmentId: late.h.id,
      requester: { id: userA, role: "CLIENT" },
      provider,
      now: new Date(late.h.startTime.getTime() - 2 * 3600_000),
    });
    assert.equal(res2.outcome, "CANCELLED_NO_REFUND");
    assert.equal(await prisma.debt.count({ where: { appointmentId: late.h.id } }), 0, "הזמנה ששולמה אינה מקבלת חוב ביטול מאוחר");
  });

  test("הנחה ששמורה להזמנה שההחזקה שלה פגה משתחררת בניסיון הרכישה הבא, בלי להמתין ל-cron", async () => {
    const u = await mkEligibleUser();
    const a = await holdAndStart(u, "ROOM3", 10);
    assert.equal(a.started.amountAgorot, 5625);
    // ההחזקה פגה, ואף ניקוי (expireStaleHolds) לא רץ
    await prisma.appointment.update({ where: { id: a.hold.id }, data: { holdExpiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await userOf(u)).trialDiscountReservedAppointmentId, a.hold.id);

    const b = await holdAndStart(u, "ROOM4", 10);
    assert.equal(b.started.amountAgorot, 5625, "ההטבה עברה להזמנה החדשה");
    assert.equal((await userOf(u)).trialDiscountReservedAppointmentId, b.hold.id);
    assert.equal((await userOf(u)).trialDiscountUsedAt, null);
  });

  test("הנחה ששמורה להחזקה פעילה אינה משתחררת בניסיון רכישה נוסף (אין ניצול כפול)", async () => {
    const u = await mkEligibleUser();
    const a = await holdAndStart(u, "ROOM3", 10);
    const second = await extraHold(u, "ROOM4", 10);
    const b = await svc.startBookingPayment({ appointmentId: second.id, userId: u, provider });
    assert.equal(a.started.amountAgorot, 5625);
    assert.equal(b.amountAgorot, 7500);
    assert.equal((await userOf(u)).trialDiscountReservedAppointmentId, a.hold.id);
  });

  // ───────────── תמחור מנהל להזמנה ידנית (מחיר ידני / הנחה באחוזים) ─────────────

  /** פותח תשלום מנהל להזמנה (ROOM3, שעה = 75 ₪) עם תמחור מנהל */
  const adminStart = (userId: string, hour: number, input: import("@/lib/payments/admin-pricing").AdminPricingInput, extra: { expectedFinalAgorot?: number; useBalance?: boolean } = {}) =>
    hold(userId, "ROOM3", hour).then(async (h) => ({
      hold: h,
      started: await svc.startBookingPayment({
        appointmentId: h.id,
        userId,
        provider,
        useBalance: extra.useBalance ?? false,
        adminPricing: { adminId, input, expectedFinalAgorot: extra.expectedFinalAgorot },
      }),
    }));

  test("תמחור מנהל, מחיר סופי ידני: החיוב בפועל שווה למחיר שאושר בשרת, וההזמנה נרשמת עם המחיר המקורי, ההנחה והמנהל", async () => {
    const { hold: h, started } = await adminStart(userA, 10, { mode: "MANUAL", finalAgorot: 5000 }, { expectedFinalAgorot: 5000 });
    assert.equal(started.amountAgorot, 5000);
    const pay = await payOf(started.paymentId);
    assert.equal(pay.amountAgorot, 5000);
    assert.equal(pay.adminPricingMode, "MANUAL");
    assert.equal(pay.adminListPriceAgorot, 7500);
    assert.equal(pay.adminDiscountAgorot, 2500);
    assert.equal(pay.adminPricedById, adminId);
    assert.equal(pay.discountAgorot, 0, "אין ערבוב עם הנחת הזמנה ראשונה");
    // הספק קיבל בדיוק את הסכום המאושר
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).amountAgorot, 5000);

    await provider.completeCheckout(started.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");
    const appt = await apptOf(h.id);
    assert.equal(appt.paidCashAgorot, 5000);
    assert.equal(appt.agreedListPriceAgorot, 7500);
    assert.equal(appt.agreedDiscountAgorot, 2500);
    assert.equal(appt.agreedPriceAgorot, 5000);

    const logs = await prisma.auditLog.findMany({ where: { action: "booking_admin_price", entityId: h.id } });
    assert.equal(logs.length, 1);
    assert.equal(logs[0].adminId, adminId);
    assert.equal(logs[0].paymentId, started.paymentId);
    assert.deepEqual(logs[0].before, { listPriceAgorot: 7500 });
    assert.deepEqual(logs[0].after, { mode: "MANUAL", finalAgorot: 5000, discountAgorot: 2500, discountBp: null });
  });

  test("תמחור מנהל, הנחה באחוזים: 20% מ-75 ₪ = 60 ₪; אחוז מותאם 12.5% מעוגל לאגורה", async () => {
    const a = await adminStart(userA, 10, { mode: "PERCENT", percent: 20 });
    assert.equal(a.started.amountAgorot, 6000);
    const pa = await payOf(a.started.paymentId);
    assert.equal(pa.adminDiscountBp, 2000);
    assert.equal(pa.adminDiscountAgorot, 1500);

    const b = await adminStart(userB, 11, { mode: "PERCENT", percent: 12.5 });
    assert.equal(b.started.amountAgorot, 6562, "12.5% מ-7500 אגורות = 937.5, מעוגל ל-938, סופי 6562");
    assert.equal((await payOf(b.started.paymentId)).adminDiscountAgorot, 938);
  });

  test("תמחור מנהל לא משתנה ולא מצטבר: הנחת הזמנה ראשונה לא ניתנת ולא נצרכת", async () => {
    const u = await mkEligibleUser();
    const { hold: h, started } = await adminStart(u, 10, { mode: "PERCENT", percent: 10 });
    assert.equal(started.amountAgorot, 6750, "10% מ-75 ₪ בלבד, בלי 25% נוספים");
    const user = await userOf(u);
    assert.equal(user.trialDiscountReservedAppointmentId, null, "לא נשמרה הטבת הזמנה ראשונה");
    await provider.completeCheckout(started.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");
    assert.equal((await userOf(u)).trialDiscountUsedAt, null, "ההטבה נשארת זמינה ללקוח");
    assert.equal((await apptOf(h.id)).agreedDiscountAgorot, 750);
  });

  test("מחיר רגיל כברירת מחדל: בלי תמחור מנהל, הסכום והרשומה כמו לקוח (ללא שדות מנהל ובלי רשומת ביקורת)", async () => {
    const { hold: h, started } = await adminStart(userA, 10, { mode: "REGULAR" });
    assert.equal(started.amountAgorot, 7500);
    const pay = await payOf(started.paymentId);
    assert.equal(pay.adminPricingMode, null);
    assert.equal(pay.adminDiscountAgorot, 0);
    assert.equal(await prisma.auditLog.count({ where: { action: "booking_admin_price", entityId: h.id } }), 0);
  });

  test("תמחור מנהל לא תקין נדחה בשרת: מעל המחיר הרגיל, מתחת ל-₪1, לא שלם, אחוז 0/100/שלילי, ועם יתרה", async () => {
    const bad: import("@/lib/payments/admin-pricing").AdminPricingInput[] = [
      { mode: "MANUAL", finalAgorot: 7501 },
      { mode: "MANUAL", finalAgorot: 99 },
      { mode: "MANUAL", finalAgorot: 0 },
      { mode: "MANUAL", finalAgorot: 5000.5 },
      { mode: "PERCENT", percent: 0 },
      { mode: "PERCENT", percent: 100 },
      { mode: "PERCENT", percent: -5 },
      { mode: "PERCENT", percent: 99.5 },
    ];
    const h = await hold(userA, "ROOM3", 10);
    for (const input of bad) {
      await assert.rejects(
        () => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, useBalance: false, adminPricing: { adminId, input } }),
        (err: unknown) => err instanceof svc.PaymentFlowError && err.code === "INVALID",
        JSON.stringify(input)
      );
    }
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id } }), 0, "שום תשלום לא נפתח");

    // תמחור ידני אינו ניתן בשילוב ניצול יתרה (כללי הכרטיסיות לא משתנים)
    await prisma.hoursPackage.create({
      data: { userId: userA, hours: 5, minutesTotal: 300, minutesRemaining: 30, pricePaidAgorot: 30000, purchasedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    });
    await assert.rejects(
      () => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, useBalance: true, adminPricing: { adminId, input: { mode: "PERCENT", percent: 10 } } }),
      (err: unknown) => err instanceof svc.PaymentFlowError && err.code === "INVALID"
    );
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id } }), 0);
  });

  test("הסכום שהמנהל ראה חייב להתאים למה שהשרת מחשב: אחרת לא נפתח תשלום", async () => {
    const h = await hold(userA, "ROOM3", 10);
    await assert.rejects(
      () => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, useBalance: false, adminPricing: { adminId, input: { mode: "PERCENT", percent: 10 }, expectedFinalAgorot: 6000 } }),
      (err: unknown) => err instanceof svc.PaymentFlowError && err.code === "PLAN_CHANGED"
    );
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id } }), 0);
  });

  test("כפל חיובים: לחיצה כפולה על אותו תמחור מחזירה את אותו תשלום; שינוי תמחור מחליף את הממתין (הישן מבוטל) ואין שני תשלומים פעילים", async () => {
    const h = await hold(userA, "ROOM3", 10);
    const go = (input: import("@/lib/payments/admin-pricing").AdminPricingInput) =>
      svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, useBalance: false, adminPricing: { adminId, input } });
    const first = await go({ mode: "PERCENT", percent: 20 });
    const again = await go({ mode: "PERCENT", percent: 20 });
    assert.equal(again.paymentId, first.paymentId);
    const changed = await go({ mode: "MANUAL", finalAgorot: 4000 });
    assert.notEqual(changed.paymentId, first.paymentId);
    assert.equal(changed.amountAgorot, 4000);
    assert.equal((await payOf(first.paymentId)).status, "CANCELLED");
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id, status: "PENDING" } }), 1);

    // חזרה למחיר רגיל מחליפה שוב, וההזמנה מאושרת רק פעם אחת בסכום האחרון
    const regular = await go({ mode: "REGULAR" });
    assert.equal(regular.amountAgorot, 7500);
    assert.equal((await payOf(changed.paymentId)).status, "CANCELLED");
    await provider.completeCheckout(regular.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: regular.paymentId, provider })).outcome, "CONFIRMED");
    const appt = await apptOf(h.id);
    assert.equal(appt.paidCashAgorot, 7500);
    assert.equal(appt.agreedDiscountAgorot, 0);
  });

  test("תמחור מנהל לא מנכה שעות ולא משנה יתרה: תשלום מלא באשראי נשאר בלי ניכוי, גם כשללקוח יש יתרה", async () => {
    const pkg = await prisma.hoursPackage.create({
      data: { userId: userA, hours: 5, minutesTotal: 300, minutesRemaining: 300, pricePaidAgorot: 30000, purchasedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    });
    const { hold: h, started } = await adminStart(userA, 10, { mode: "PERCENT", percent: 50 }, { useBalance: false });
    assert.equal(started.packageMinutes, 0);
    assert.equal(started.amountAgorot, 3750);
    await provider.completeCheckout(started.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");
    assert.equal((await apptOf(h.id)).paidFromBalanceMinutes, 0);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 300);
  });

  test("מימוש יתרה בלבד (confirm-balance) אינו מושפע מתמחור: ניכוי שעות פעם אחת ובלי תשלום בכסף", async () => {
    const pkg = await prisma.hoursPackage.create({
      data: { userId: userA, hours: 5, minutesTotal: 300, minutesRemaining: 300, pricePaidAgorot: 30000, purchasedAt: new Date(), expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    });
    const h = await hold(userA, "ROOM3", 10);
    const r1 = await svc.confirmBookingFromBalance({ appointmentId: h.id, userId: userA, provider });
    const r2 = await svc.confirmBookingFromBalance({ appointmentId: h.id, userId: userA, provider });
    assert.equal(r1.outcome, "CONFIRMED");
    assert.equal(r2.outcome, "ALREADY_CONFIRMED");
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 240, "ניכוי יחיד של 60 דקות");
    assert.equal((await apptOf(h.id)).paidCashAgorot, 0);
  });

  test("מסלול הלקוח אינו מקבל תמחור: בלי adminPricing הסכום תמיד המחיר הרגיל וללא שדות מנהל", async () => {
    const h = await hold(userA, "ROOM3", 10);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, useBalance: false });
    assert.equal(started.amountAgorot, 7500);
    assert.equal((await payOf(started.paymentId)).adminPricingMode, null);
  });

  test("דגל נפרד: ספק אמיתי + מנהל מותר רק עם הדגל של המנהל, ולקוח נשאר חסום גם כשדגל המנהל פתוח", async () => {
    const real = Object.create(provider, { name: { value: "make-grow" } }) as typeof provider;
    const saved = { a: process.env.ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED, c: process.env.ONLINE_BOOKING_PAYMENT_ENABLED };
    try {
      delete process.env.ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED;
      delete process.env.ONLINE_BOOKING_PAYMENT_ENABLED;
      const h = await hold(userA, "ROOM3", 10);
      const adminCall = () => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider: real, useBalance: false, adminPricing: { adminId, input: { mode: "REGULAR" } } });
      const customerCall = () => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider: real, useBalance: false });
      await assert.rejects(adminCall, (e: unknown) => e instanceof svc.PaymentFlowError && e.code === "INVALID");
      await assert.rejects(customerCall, (e: unknown) => e instanceof svc.PaymentFlowError && e.code === "INVALID");

      process.env.ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED = "true";
      await assert.rejects(customerCall, (e: unknown) => e instanceof svc.PaymentFlowError && e.code === "INVALID", "דגל המנהל לא פותח תשלום ללקוחות");
      assert.equal(await prisma.payment.count({ where: { appointmentId: h.id } }), 0);
      assert.equal((await adminCall()).amountAgorot, 7500);
    } finally {
      for (const [k, v] of [["ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED", saved.a], ["ONLINE_BOOKING_PAYMENT_ENABLED", saved.c]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  // ───────────── הזמנה של כמה שעות רצופות ─────────────

  /** מועד של כמה שעות רצופות, כהזמנה אחת */
  const span = (hour: number, hours: number) => ({
    startTime: slot(hour).startTime,
    endTime: new Date(slot(hour).startTime.getTime() + hours * 3600_000),
  });
  const holdSpan = (userId: string, roomKey: RoomKey, hour: number, hours: number) =>
    svc.holdRoom({ userId, roomKey, ...span(hour, hours), source: "WEB" });
  const newPackage = (userId: string, minutes: number) =>
    prisma.hoursPackage.create({
      data: { userId, hours: 20, minutesTotal: 1200, minutesRemaining: minutes, pricePaidAgorot: 30000, expiresAt: new Date(Date.now() + 365 * 86_400_000) },
    });
  const minutesLeft = async (id: string) => (await prisma.hoursPackage.findUniqueOrThrow({ where: { id } })).minutesRemaining;

  test("כמה שעות: שורה אחת, מחיר לפי המשך וסוג החדר", async () => {
    for (const [roomKey, hours, agorot] of [["ROOM3", 3, 22500], ["ROOM1_2", 2, 30000], ["ROOM4", 4, 30000]] as const) {
      await wipe();
      const h = await holdSpan(userA, roomKey, 9, hours);
      const quote = await svc.quoteHold({ appointmentId: h.id, userId: userA });
      assert.equal(quote.cashAgorot, agorot, `${roomKey} ${hours}`);
      assert.equal(await prisma.appointment.count(), 1);
    }
  });

  test("כמה שעות: כל שעה בטווח חסומה, גם בחדר המשולב; מועד צמוד לפני ואחרי פנוי", async () => {
    await holdSpan(userA, "ROOM1", 10, 3); // 10–13
    for (const [hour, hours] of [[9, 2], [11, 1], [12, 1], [12, 4], [9, 4]] as const) {
      await assert.rejects(() => holdSpan(userB, "ROOM1", hour, hours), booking.BookingError, `${hour}+${hours}`);
      await assert.rejects(() => holdSpan(userB, "ROOM1_2", hour, hours), booking.BookingError, `משולב ${hour}+${hours}`);
    }
    await holdSpan(userB, "ROOM1", 9, 1);
    await holdSpan(userA, "ROOM1", 13, 1);
  });

  test("כמה שעות: מעל 4 שעות נדחה גם בשרת", async () => {
    await assert.rejects(() => holdSpan(userA, "ROOM3", 9, 5), booking.BookingError);
    assert.equal(await prisma.appointment.count(), 0);
  });

  test("מקביליות: שתי הזמנות ארוכות עם חפיפה חלקית — רק אחת נתפסת", async () => {
    for (let round = 0; round < 10; round++) {
      await wipe();
      const results = await Promise.allSettled([holdSpan(userA, "ROOM3", 9, 3), holdSpan(userB, "ROOM3", 11, 4)]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, `סבב ${round}`);
      assert.equal(await prisma.appointment.count({ where: { status: "PENDING_PAYMENT" } }), 1);
    }
  });

  test("שינוי משך מחליף את השמירה (לא חוזר אליה ולא משאיר שתיים); אותו משך ממשיך אותה", async () => {
    const active = () => prisma.appointment.findMany({ where: { userId: userA, status: "PENDING_PAYMENT" } });
    const one = await holdSpan(userA, "ROOM3", 10, 1);
    const three = await holdSpan(userA, "ROOM3", 10, 3);
    assert.notEqual(three.id, one.id);
    assert.equal((await apptOf(one.id)).status, "CANCELLED");
    assert.deepEqual((await active()).map((a) => a.id), [three.id]);
    assert.equal((await holdSpan(userA, "ROOM3", 10, 3)).id, three.id);

    const two = await holdSpan(userA, "ROOM3", 10, 2);
    assert.deepEqual((await active()).map((a) => a.id), [two.id]);
    await holdSpan(userB, "ROOM3", 12, 1); // השעה השלישית שוחררה
  });

  test("שינוי משך שנדחה (תפוס) משאיר את השמירה הקודמת", async () => {
    await holdSpan(userB, "ROOM3", 12, 1);
    const mine = await holdSpan(userA, "ROOM3", 10, 1);
    await assert.rejects(() => holdSpan(userA, "ROOM3", 10, 3), booking.BookingError);
    assert.equal((await apptOf(mine.id)).status, "PENDING_PAYMENT");
  });

  test("שינוי משך כשיש תשלום פתוח: נחסם, והסכום לתשלום נשאר לפי המשך שנשמר", async () => {
    const h = await holdSpan(userA, "ROOM3", 10, 2);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    assert.equal(started.amountAgorot, 15000);
    await assert.rejects(() => holdSpan(userA, "ROOM3", 10, 3), { code: "HOLD_PAYMENT_OPEN" });
    assert.equal((await apptOf(h.id)).endTime.getTime(), span(10, 2).endTime.getTime());
  });

  test("הנחת 25% חלה על מלוא סכום ההזמנה הארוכה, וההחזר בביטול מוקדם הוא הסכום ששולם", async () => {
    const u = await mkEligibleUser();
    const h = await holdSpan(u, "ROOM3", 10, 3);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: u, provider });
    assert.equal(started.amountAgorot, 16875);
    await provider.completeCheckout(started.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");
    const exactly24h = new Date(h.startTime.getTime() - 24 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: u, role: "CLIENT" }, provider, now: exactly24h });
    assert.equal(res.outcome, "REFUNDED");
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 16875);
    await holdSpan(userB, "ROOM3", 10, 3); // כל שלוש השעות שוחררו
  });

  test("ביטול בפחות מ-24 שעות מתחילת הזמנה ארוכה: בלי החזר, גם אם השעות המאוחרות רחוקות יותר", async () => {
    const h = await holdSpan(userA, "ROOM3", 10, 4);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    const within = new Date(h.startTime.getTime() - 23 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: within });
    assert.equal(res.outcome, "CANCELLED_NO_REFUND");
  });

  test("כרטיסייה: מנוכות כל שעות ההזמנה (בחדר המשולב כפול), ובביטול מוקדם הן חוזרות", async () => {
    for (const [roomKey, hours, used] of [["ROOM3", 3, 180], ["ROOM1_2", 2, 240]] as const) {
      await wipe();
      const pack = await newPackage(userA, 600);
      const h = await holdSpan(userA, roomKey, 10, hours);
      const res = await svc.confirmBookingFromBalance({ appointmentId: h.id, userId: userA, provider });
      assert.equal(res.outcome, "CONFIRMED");
      assert.equal(await minutesLeft(pack.id), 600 - used, roomKey);
      const early = new Date(h.startTime.getTime() - 48 * 3600_000);
      await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: early });
      assert.equal(await minutesLeft(pack.id), 600, roomKey);
    }
  });

  test("כרטיסייה שמכסה חלק מההזמנה: השאר בכסף במחיר מלא", async () => {
    const u = await mkEligibleUser();
    await newPackage(u, 60);
    const h = await holdSpan(u, "ROOM3", 10, 3);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: u, provider });
    assert.equal(started.packageMinutes, 60);
    assert.equal(started.amountAgorot, 15000);
  });

  test("הזמנת מנהל ארוכה: חוב אחד במחיר כל המשך", async () => {
    const res = await svc.createAdminBookingWithDebt({ adminId, userId: userA, roomKey: "ROOM3", ...span(10, 4) });
    assert.equal(res.debt?.amountAgorot, 30000);
    assert.equal(await prisma.appointment.count(), 1);
  });

  test("מחיר פרטני לחדר: חל על האתר, הטלפון וההזמנה הידנית; מושבת = ברירת המחדל; הזמנה קיימת אינה משתנה", async () => {
    const pricingDb = await import("@/lib/payments/pricing-db");
    const base = await pricingDb.getRegularPricing();
    const input = { hourlyAgorot: base.hourlyAgorot, workshopHourlyAgorot: base.workshopHourlyAgorot };
    const before = await hold(userB, "ROOM3", 9);
    try {
      await pricingDb.saveRegularPricing({ adminId, input, rooms: [{ roomKey: "ROOM3", hourlyAgorot: 9000, active: true }] });
      // החזקה שנוצרה לפני השינוי שומרת את המחיר
      assert.equal((await svc.quoteHold({ appointmentId: before.id, userId: userB, useBalance: false })).cashAgorot, base.hourlyAgorot);

      const { started } = await holdAndStart(userA, "ROOM3", 12);
      assert.equal(started.amountAgorot, 9000);
      const manual = await svc.createAdminBookingWithDebt({ adminId, userId: userA, roomKey: "ROOM3", ...slot(15) });
      assert.equal(manual.debt?.amountAgorot, 9000);
      const appt = await prisma.appointment.findUniqueOrThrow({ where: { id: manual.appointment.id } });
      assert.equal(appt.agreedPriceAgorot, 9000);
      // חדר אחר אינו מושפע
      assert.equal(pricingDb.hourlyAgorotFor(await pricingDb.getRegularPricing(), "ROOM4"), base.hourlyAgorot);

      const [row] = await pricingDb.listRoomPrices();
      await pricingDb.saveRegularPricing({ adminId, input, rooms: [{ id: row.id, roomKey: "ROOM3", hourlyAgorot: 9000, active: false }] });
      assert.equal(pricingDb.hourlyAgorotFor(await pricingDb.getRegularPricing(), "ROOM3"), base.hourlyAgorot);
      // תשלום שכבר נפתח נשאר בסכום שלו
      assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: started.paymentId } })).amountAgorot, 9000);
      // כפילות לאותו חדר נדחית
      await assert.rejects(() => pricingDb.saveRegularPricing({ adminId, input, rooms: [{ roomKey: "ROOM3", hourlyAgorot: 8000, active: true }] }), { code: "CONFLICT" });
      await assert.rejects(
        () => pricingDb.saveRegularPricing({ adminId, input, rooms: [{ roomKey: "ROOM4", hourlyAgorot: 8000, active: true }, { roomKey: "ROOM4", hourlyAgorot: 7000, active: true }] }),
        { code: "INVALID" },
      );
      assert.equal(await prisma.roomPrice.count(), 1);
    } finally {
      await prisma.roomPrice.deleteMany({});
    }
  });

  test("לא נפתח חיוב בסכום גבוה מהסכום שהלקוח ראה", async () => {
    const h = await hold(userA, "ROOM3", 10);
    const shown = (await svc.quoteHold({ appointmentId: h.id, userId: userA })).cashAgorot;
    await assert.rejects(() => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, expectedAmountAgorot: shown - 100 }), { code: "PLAN_CHANGED" });
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id, providerPaymentId: { not: null } } }), 0);
    // אחרי שהלקוח רואה את הסכום ומאשר שוב, אותו תשלום נפתח
    assert.equal((await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, expectedAmountAgorot: shown })).amountAgorot, shown);
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id } }), 1);
  });

  // ───────────── ניהול מבצעים ─────────────

  test("מבצעים: כיבוי מבטל את ההנחה, פרסום אינו משפיע, וסכום/אחוז נאכפים בחיוב", async () => {
    const userId = await mkEligibleUser();
    const set = (data: object) => prisma.promotion.update({ where: { id: "intro-25" }, data });
    try {
      const h = await hold(userId, "ROOM3", 10);
      const quote = () => svc.quoteHold({ appointmentId: h.id, userId });
      await set({ active: false });
      assert.equal((await quote()).discountAgorot, 0);
      await set({ active: true, published: false, discountType: "AMOUNT", discountValue: 1000, discountLabel: "מבצע" });
      const q = await quote();
      assert.deepEqual([q.discountAgorot, q.discountLabel, q.cashAgorot], [1000, "מבצע", q.fullPriceAgorot - 1000]);
      const started = await svc.startBookingPayment({ appointmentId: h.id, userId, provider });
      const pay = await payOf(started.paymentId);
      assert.deepEqual([pay.amountAgorot, pay.discountAgorot, pay.promotionId, pay.discountOnce], [q.cashAgorot, 1000, "intro-25", true]);
    } finally {
      await set({ active: true, published: true, discountType: "PERCENT", discountValue: 25, discountLabel: "הנחת היכרות" });
    }
  });

  test("מבצעים: מבצע שאינו חד-פעמי חל גם על מי שניצל את ההטבה, ואינו מנצל אותה ללקוח זכאי", async () => {
    const promo = await prisma.promotion.create({
      data: { title: "קבוע", discountLabel: "הנחה קבועה", discountType: "PERCENT", discountValue: 30, appliesToBooking: true, usageLimit: "UNLIMITED", active: true },
    });
    try {
      for (const [userId, hour] of [[userA, 10], [await mkEligibleUser(), 12]] as const) {
        const before = (await userOf(userId)).trialDiscountUsedAt;
        const { hold: h, started } = await holdAndStart(userId, "ROOM3", hour);
        const pay = await payOf(started.paymentId);
        assert.deepEqual([pay.promotionId, pay.discountOnce], [promo.id, false]);
        await provider.completeCheckout(started.providerPaymentId!, "success");
        await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
        assert.equal((await apptOf(h.id)).status, "CONFIRMED");
        const user = await userOf(userId);
        assert.deepEqual(user.trialDiscountUsedAt, before);
        assert.equal(user.trialDiscountReservedAppointmentId, null);
      }
    } finally {
      await prisma.promotion.delete({ where: { id: promo.id } });
    }
  });

  const specific = (data: object = {}) =>
    prisma.promotion.create({
      data: { title: "ספציפי", discountLabel: "הנחת מבצע", discountType: "PERCENT", discountValue: 40, appliesToBooking: true, cardIds: ["regular-5"], usageLimit: "ONCE", active: true, ...data },
    });
  const redemption = (userId: string, promotionId: string) => prisma.promotionRedemption.findUnique({ where: { userId_promotionId: { userId, promotionId } } });
  const pay = async (userId: string, hour: number, outcome: "success" | "failure" = "success") => {
    const flow = await holdAndStart(userId, "ROOM3", hour);
    await provider.completeCheckout(flow.started.providerPaymentId!, outcome);
    await svc.finalizeBookingPayment({ paymentId: flow.started.paymentId, provider });
    return payOf(flow.started.paymentId);
  };

  test("מבצע חד-פעמי ספציפי: ניתן גם למי שניצל את ההיכרות, פעם אחת, ואינו נוגע בהטבת ההיכרות", async () => {
    const promo = await specific();
    try {
      assert.equal((await pay(userA, 10, "failure")).promotionId, promo.id);
      assert.deepEqual([(await redemption(userA, promo.id))?.usedAt, (await redemption(userA, promo.id))?.reservedAppointmentId], [null, null]);
      await wipe();
      assert.equal((await pay(userA, 11)).promotionId, promo.id);
      assert.ok((await redemption(userA, promo.id))?.usedAt);
      assert.equal((await pay(userA, 12)).discountAgorot, 0);

      const fresh = await mkEligibleUser();
      assert.equal((await pay(fresh, 13)).promotionId, promo.id);
      assert.equal((await userOf(fresh)).trialDiscountUsedAt, null);
      assert.equal((await pay(fresh, 14)).promotionId, "intro-25");
      assert.ok((await userOf(fresh)).trialDiscountUsedAt);
      assert.equal((await pay(fresh, 15)).discountAgorot, 0);
    } finally {
      await prisma.promotion.delete({ where: { id: promo.id } });
    }
  });

  test("מבצע חד-פעמי ספציפי: שתי הזמנות מקבילות מקבלות אותו פעם אחת, ושמירה שפגה משתחררת", async () => {
    const promo = await specific();
    try {
      const h1 = await hold(userA, "ROOM3", 10);
      const h2 = await extraHold(userA, "ROOM4", 12);
      const started = await Promise.all([h1, h2].map((h) => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider })));
      const discounts = await Promise.all(started.map(async (s) => (await payOf(s.paymentId)).discountAgorot));
      assert.equal(discounts.filter((d) => d > 0).length, 1);
      await prisma.appointment.updateMany({ data: { holdExpiresAt: new Date(Date.now() - 1000) } });
      const h3 = await hold(userA, "ROOM3", 14);
      assert.ok((await svc.quoteHold({ appointmentId: h3.id, userId: userA })).discountAgorot > 0);
    } finally {
      await prisma.promotion.delete({ where: { id: promo.id } });
    }
  });

  test("תאריכי תוקף: לפני ההתחלה ואחרי הסיום אין הנחה בהצעה ובחיוב; היום הראשון והאחרון כלולים", async () => {
    const { jerusalemParts } = await import("@/lib/opening-hours");
    const day = (offset: number) => jerusalemParts(new Date(Date.now() + offset * 86_400_000)).date;
    const promo = await specific({ usageLimit: "UNLIMITED" });
    try {
      const h = await hold(userA, "ROOM3", 10);
      const set = (startDate: string | null, endDate: string | null) => prisma.promotion.update({ where: { id: promo.id }, data: { startDate, endDate } });
      const quoted = async () => (await svc.quoteHold({ appointmentId: h.id, userId: userA })).discountAgorot;
      await set(day(2), null);
      assert.equal(await quoted(), 0);
      await set(null, day(-2));
      assert.equal(await quoted(), 0);
      const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
      assert.equal((await payOf(started.paymentId)).discountAgorot, 0);
      await set(day(0), day(0));
      assert.ok((await quoted()) > 0);
    } finally {
      await prisma.promotion.delete({ where: { id: promo.id } });
    }
  });

  test("מבצע חד-פעמי ספציפי לכרטיסייה: נשמר לרכישה, משתחרר כשנכשלה ומנוצל כשהופעלה", async () => {
    const promo = await specific();
    const pkgs = await import("@/lib/payments/packages");
    await prisma.user.update({ where: { id: userA }, data: { adultDeclaredAt: new Date() } });
    try {
      const buy = async (n: number, outcome: "success" | "failure") => {
        const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: `promo-card-key-000${n}`, provider });
        assert.equal((await redemption(userA, promo.id))?.reservedPaymentId ?? null, (await payOf(started.paymentId)).discountAgorot > 0 ? started.paymentId : null);
        await provider.completeCheckout(started.providerPaymentId!, outcome);
        await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider });
        return payOf(started.paymentId);
      };
      assert.equal((await buy(1, "failure")).promotionId, promo.id);
      assert.equal((await redemption(userA, promo.id))?.reservedPaymentId, null);
      assert.equal((await buy(2, "success")).promotionId, promo.id);
      assert.ok((await redemption(userA, promo.id))?.usedAt);
      assert.equal((await buy(3, "success")).discountAgorot, 0);
    } finally {
      await prisma.promotion.delete({ where: { id: promo.id } });
    }
  });
});
