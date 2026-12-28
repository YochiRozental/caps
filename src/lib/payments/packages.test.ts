import { maxPaymentsForAmount } from "@/lib/payments/installments";
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { RoomKey } from "@/generated/prisma/client";
import type { PaymentProvider, VerifiedPaymentStatus } from "@/lib/payments/provider";
import { PaymentError } from "@/lib/payments/provider";

// בדיקות אינטגרציה של חבילות שעות, יתרות ותשלום משולב מול PostgreSQL מקומי ייעודי (נפרד ממסדי הבדיקות האחרים,
// כי הקבצים רצים במקביל וכל אחד מנקה את הנתונים שלו). רצות רק כש-PACKAGES_TEST_DATABASE_URL מוגדר ומצביע על מסד
// מקומי בשם *_test. דוגמה:
//   PACKAGES_TEST_DATABASE_URL=postgresql://user:pass@localhost:5433/clinics_packages_test npm test
const testUrl = process.env.PACKAGES_TEST_DATABASE_URL;

function assertLocalTestDatabase(url: string) {
  const parsed = new URL(url);
  const local = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname);
  const name = parsed.pathname.replace(/^\//, "");
  if (!local || !name.endsWith("_test")) {
    throw new Error("PACKAGES_TEST_DATABASE_URL חייב להצביע על מסד מקומי ששמו מסתיים ב-_test");
  }
}

const SECRET = "packages-test-secret-0123456789";
const MIN = 60_000;
const DAY = 24 * 3600_000;
const HOURLY_AGOROT = 7500; // 75 ₪ לשעה, זהה לערך הזרוע בשורת RegularPricing של מסד הבדיקות
const HOURS_PACKAGES = [
  { hours: 5, priceAgorot: 30000 },
  { hours: 10, priceAgorot: 55000 },
  { hours: 20, priceAgorot: 100000 },
];

describe("חבילות שעות, יתרות ותשלום משולב: מול PostgreSQL מקומי", { skip: !testUrl && "PACKAGES_TEST_DATABASE_URL לא מוגדר" }, () => {
  type Db = typeof import("@/lib/prisma").prisma;
  let prisma: Db;
  let booking: typeof import("@/lib/booking");
  let svc: typeof import("@/lib/payments/booking-payment");
  let pkgs: typeof import("@/lib/payments/packages");
  let bal: typeof import("@/lib/payments/balances");
  let views: typeof import("@/lib/payments/views");
  let pricing: typeof import("@/lib/payments/pricing");
  let policy: typeof import("@/lib/payments/policy");
  let MockPaymentProvider: typeof import("@/lib/payments/testing/mock-provider").MockPaymentProvider;
  let PrismaMockStore: typeof import("@/lib/payments/mock-store").PrismaMockStore;

  let provider: InstanceType<typeof MockPaymentProvider>;
  let userA: string;
  let userB: string;
  let pendingUser: string;
  let blockedUser: string;
  let adminId: string;
  let mondayMs: number;

  const slot = (hour: number, minutes = 60) => {
    const startTime = new Date(mondayMs + hour * 3600_000);
    return { startTime, endTime: new Date(startTime.getTime() + minutes * MIN) };
  };

  const newProvider = () => new MockPaymentProvider(SECRET, new PrismaMockStore(prisma));

  const setCardPrice = (hours: number, priceAgorot: number) => prisma.packageCatalogItem.updateMany({ where: { hours, workshop: false, active: true }, data: { priceAgorot } });
  const cardPrice = async (hours: number) => (await prisma.packageCatalogItem.findFirstOrThrow({ where: { hours, workshop: false, active: true } })).priceAgorot;

  async function wipe() {
    await prisma.packageCancellationRequest.deleteMany({});
    await prisma.creditUsage.deleteMany({});
    await prisma.packageUsage.deleteMany({});
    await prisma.credit.deleteMany({});
    await prisma.refund.deleteMany({});
    await prisma.paymentAnomaly.deleteMany({});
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
    // התראות חריגה לעולם לא נשלחות מבדיקות, גם אם .env המקומי כולל SMTP
    delete process.env.SMTP_HOST;
    ({ prisma } = await import("@/lib/prisma"));
    booking = await import("@/lib/booking");
    svc = await import("@/lib/payments/booking-payment");
    pkgs = await import("@/lib/payments/packages");
    bal = await import("@/lib/payments/balances");
    views = await import("@/lib/payments/views");
    pricing = await import("@/lib/payments/pricing");
    policy = await import("@/lib/payments/policy");
    ({ MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider"));
    ({ PrismaMockStore } = await import("@/lib/payments/mock-store"));
    const { jerusalemParts } = await import("@/lib/opening-hours");
    const { dayLimit } = await import("@/lib/shabbat/rules");

    const d = new Date();
    d.setDate(d.getDate() + 90);
    while (jerusalemParts(d).weekday !== 1 || dayLimit(jerusalemParts(d).date)) d.setDate(d.getDate() + 1);
    d.setUTCHours(0, 0, 0, 0);
    mondayMs = d.getTime();

    await wipe();
    await prisma.user.deleteMany({ where: { email: { startsWith: "pkg-" } } });
    const mk = (n: string, extra: Record<string, unknown> = {}) =>
      prisma.user.create({
        data: { name: `pkg ${n}`, email: `pkg-${n}@test.local`, passwordHash: "x", gender: "MALE", status: "APPROVED", adultDeclaredAt: new Date("2020-01-01"), trialDiscountUsedAt: new Date("2020-01-01"), ...extra },
      });
    userA = (await mk("a")).id;
    userB = (await mk("b")).id;
    pendingUser = (await mk("pending", { status: "PENDING" })).id;
    blockedUser = (await mk("blocked", { status: "BLOCKED" })).id;
    adminId = (await mk("admin", { role: "ADMIN" })).id;
    // משתמשי הבדיקה "כבר ניצלו" את הנחת ההזמנה הראשונה (לא קשורה לקובץ הזה), כדי שבדיקות המחיר/היתרה כאן
    // ימשיכו לבדוק מחיר מלא כרגיל. ראו src/lib/payments/booking-payment.test.ts לבדיקות ההנחה עצמה
    await markTrialDiscountUsed([userA, userB, pendingUser, blockedUser, adminId]);
  });

  function markTrialDiscountUsed(userIds: string[]) {
    return prisma.user.updateMany({
      where: { id: { in: userIds } },
      data: { trialDiscountUsedAt: new Date("2020-01-01T00:00:00Z"), trialDiscountReservedAppointmentId: null },
    });
  }

  beforeEach(async () => {
    await wipe();
    await markTrialDiscountUsed([userA, userB, pendingUser, blockedUser, adminId]);
    provider = newProvider();
  });

  after(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { email: { startsWith: "pkg-" } } });
    await prisma.$disconnect();
  });

  // ───────────── עזרים ─────────────

  let keyCounter = 0;
  const nextKey = () => `key-${Date.now()}-${keyCounter++}-abcdefgh`;

  /** רכישה מלאה: פתיחה, תשלום אצל הספק, אימות בשרת */
  async function buy(userId: string, hours: number, clientKey = nextKey()) {
    const started = await pkgs.startPackagePurchase({ userId, hours, clientKey, provider });
    await provider.completeCheckout(started.providerPaymentId!, "success");
    const res = await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider });
    return { started, res };
  }

  async function seedPackage(userId: string, minutes: number, expiresAt = new Date(Date.now() + 365 * DAY)) {
    return prisma.hoursPackage.create({
      data: { userId, hours: 5, pricePaidAgorot: 30000, minutesTotal: minutes, minutesRemaining: minutes, expiresAt },
    });
  }

  async function seedCredit(userId: string, minutes: number, expiresAt: Date) {
    return prisma.credit.create({ data: { userId, minutesTotal: minutes, minutesRemaining: minutes, expiresAt, reason: "test" } });
  }

  const remaining = async (userId: string) => {
    const [p, c] = await Promise.all([
      prisma.hoursPackage.aggregate({ where: { userId }, _sum: { minutesRemaining: true } }),
      prisma.credit.aggregate({ where: { userId }, _sum: { minutesRemaining: true } }),
    ]);
    return (p._sum.minutesRemaining ?? 0) + (c._sum.minutesRemaining ?? 0);
  };

  const hold = (userId: string, roomKey: RoomKey, hour: number, minutes = 60) =>
    svc.holdRoom({ userId, roomKey, ...slot(hour, minutes), source: "WEB" });

/**
   * שמירה נוספת לאותו לקוח. דרך האתר/הטלפון אין יותר מצב כזה (שמירה אחת ללקוח), אבל הוא קיים עבור
   * שמירות שנוצרו לפני הכלל ועדיין פעילות — ולכן הגנות הכסף/ההנחה חייבות להמשיך לעמוד בו.
   */
  const extraHold = async (userId: string, roomKey: RoomKey, hour: number, minutes = 60) => {
    const h = await svc.holdRoom({ userId, roomKey, ...slot(hour, minutes), source: "ADMIN" });
    return prisma.appointment.update({ where: { id: h.id }, data: { source: "WEB" } });
  };

  const confirmFromBalance = (userId: string, appointmentId: string, now?: Date) =>
    svc.confirmBookingFromBalance({ appointmentId, userId, provider, now });

  const apptOf = (id: string) => prisma.appointment.findUniqueOrThrow({ where: { id } });
  const payOf = (id: string) => prisma.payment.findUniqueOrThrow({ where: { id } });
  const usageOf = (appointmentId: string) =>
    Promise.all([prisma.packageUsage.findMany({ where: { appointmentId } }), prisma.creditUsage.findMany({ where: { appointmentId } })]);

  // ───────────── רכישת חבילות ─────────────

  test("רכישת כל אחת משלוש החבילות: מחיר מהטבלה, דקות, תוקף שנה וקשר לתשלום ולרוכש", async () => {
    for (const option of HOURS_PACKAGES) {
      const { started, res } = await buy(userA, option.hours);
      assert.equal(res.outcome, "PACKAGE_ACTIVATED");
      assert.equal(started.amountAgorot, option.priceAgorot);

      const pay = await payOf(started.paymentId);
      assert.equal(pay.status, "SUCCEEDED");
      assert.equal(pay.purpose, "PACKAGE");
      assert.equal(pay.amountAgorot, option.priceAgorot);
      assert.equal(pay.environment, "SANDBOX");

      const pkg = await prisma.hoursPackage.findUniqueOrThrow({ where: { paymentId: pay.id } });
      assert.equal(pkg.userId, userA);
      assert.equal(pkg.hours, option.hours);
      assert.equal(pkg.pricePaidAgorot, option.priceAgorot);
      assert.equal(pkg.minutesTotal, option.hours * 60);
      assert.equal(pkg.minutesRemaining, option.hours * 60);
      assert.equal(pkg.expiresAt.getTime(), pricing.packageExpiry(pkg.purchasedAt).getTime());
    }
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), 3);
    assert.equal(await remaining(userA), (5 + 10 + 20) * 60);
  });

  test("תשלום רכישה שנכשל או בוטל או שלא הושלם לא יוצר יתרה", async () => {
    const failed = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    await provider.completeCheckout(failed.providerPaymentId!, "failure");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: failed.paymentId, provider })).outcome, "PAYMENT_FAILED");

    const cancelled = await pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider });
    await provider.cancelPayment(cancelled.providerPaymentId!);
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: cancelled.paymentId, provider })).outcome, "PAYMENT_CANCELLED");

    const open = await pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: nextKey(), provider });
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: open.paymentId, provider })).outcome, "PENDING");

    assert.equal(await prisma.hoursPackage.count({}), 0);
    assert.equal(await remaining(userA), 0);
  });

  test("רכישה כפולה: אותו מפתח (לחיצה כפולה) הוא תשלום אחד וחבילה אחת, גם במקביל ובהפעלה מחדש", async () => {
    const key = nextKey();
    const starts = await Promise.all(Array.from({ length: 6 }, () => pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: key, provider })));
    assert.equal(new Set(starts.map((s) => s.paymentId)).size, 1);
    assert.equal(new Set(starts.map((s) => s.providerPaymentId)).size, 1);
    await provider.completeCheckout(starts[0].providerPaymentId!, "success");

    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => pkgs.finalizePackagePayment({ paymentId: starts[0].paymentId, provider: i % 2 ? newProvider() : provider }))
    );
    assert.equal(results.filter((r) => r.outcome === "PACKAGE_ACTIVATED").length, 1);
    assert.ok(results.every((r) => r.outcome === "PACKAGE_ACTIVATED" || r.outcome === "ALREADY_ACTIVATED"));
    assert.equal(await prisma.hoursPackage.count({}), 1);
    assert.equal(await prisma.payment.count({ where: { purpose: "PACKAGE" } }), 1);

    // כוונת רכישה חדשה (מפתח חדש) היא רכישה נוספת לגיטימית
    const second = await buy(userA, 10);
    assert.equal(second.res.outcome, "PACKAGE_ACTIVATED");
    assert.equal(await prisma.hoursPackage.count({}), 2);

    // שימוש חוזר במפתח לחבילה אחרת נדחה
    await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: key, provider }), { code: "CONFLICT" });
  });

  test("webhook כפול על רכישה: חבילה אחת", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    await provider.completeCheckout(started.providerPaymentId!, "success");
    const signed = provider.buildWebhook({ eventId: "evt_pkg", type: "payment.updated", providerPaymentId: started.providerPaymentId! });
    const results = await Promise.all(Array.from({ length: 4 }, () => svc.handlePaymentWebhook({ provider, ...signed })));
    assert.ok(results.some((r) => r.outcome === "PROCESSED"));
    assert.equal(await prisma.hoursPackage.count({}), 1);
    assert.equal((await svc.handlePaymentWebhook({ provider, ...signed })).outcome, "DUPLICATE");
  });

  test("רק לקוח מאושר רשאי לרכוש: ממתין, חסום, מנהל ומשתמש לא קיים נדחים בלי ליצור תשלום", async () => {
    for (const userId of [pendingUser, blockedUser, adminId]) {
      await assert.rejects(() => pkgs.startPackagePurchase({ userId, hours: 5, clientKey: nextKey(), provider }), { code: "FORBIDDEN" });
    }
    await assert.rejects(() => pkgs.startPackagePurchase({ userId: "nope", hours: 5, clientKey: nextKey(), provider }), { code: "NOT_FOUND" });
    await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours: 7, clientKey: nextKey(), provider }), { code: "INVALID" });
    await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: "short", provider }), { code: "INVALID" });
    assert.equal(await prisma.payment.count({}), 0);
  });

  test("כרטיסיות 50/100 שעות הוסרו מהמכירה: אין אפשרות לרכוש אותן מחדש", async () => {
    for (const hours of pricing.LEGACY_HOURS_PACKAGES.map((p) => p.hours)) {
      await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours, clientKey: nextKey(), provider }), { code: "INVALID" }, String(hours));
    }
    assert.equal(await prisma.payment.count({}), 0);
    // אך יתרה קיימת מרכישה היסטורית (למשל 100 שעות) ממשיכה לפעול במלואה: אינה תלויה ב-HOURS_PACKAGES כלל
    const legacy = await prisma.hoursPackage.create({
      data: { userId: userA, hours: 100, pricePaidAgorot: 275600, minutesTotal: 100 * 60, minutesRemaining: 100 * 60, expiresAt: new Date(Date.now() + 365 * DAY) },
    });
    const h = await hold(userA, "ROOM3", 10);
    assert.equal((await confirmFromBalance(userA, h.id)).outcome, "CONFIRMED");
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: legacy.id } })).minutesRemaining, 100 * 60 - 60);
  });

  // ───────────── ניסיונות תשלום מרובים, חיוב מרובה ותשלום אחרי ביטול ─────────────

  /** ספק שמחזיר תשובת אימות מתוסרטת (כשמוגדרת), אחרת מתנהג כמו ה-Mock: מדמה ספק שרואה את כל העסקאות */
  function scripted(base: PaymentProvider, script: Map<string, Omit<VerifiedPaymentStatus, "providerPaymentId" | "refundedAgorot">>) {
    return new Proxy(base, {
      get(target, key) {
        if (key === "getPaymentStatus") {
          return async (id: string) => {
            const s = script.get(id);
            return s ? { providerPaymentId: id, refundedAgorot: 0, ...s } : target.getPaymentStatus(id);
          };
        }
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as PaymentProvider;
  }
  const paidTx = (...ids: string[]) => ids.map((transactionId) => ({ transactionId, amountAgorot: 30000 }));
  const anomaliesOf = (paymentId: string) => prisma.paymentAnomaly.findMany({ where: { paymentId } });

  test("ניסיון שנכשל ואחריו ניסיון מוצלח באותו קישור: הרכישה אינה נסגרת לצמיתות ומופעלת פעם אחת", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    await provider.completeCheckout(started.providerPaymentId!, "failure");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider })).outcome, "PAYMENT_FAILED");
    assert.equal((await payOf(started.paymentId)).status, "FAILED");

    const script = new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: paidTx("TX2") }]]);
    const later = scripted(provider, script);
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: later })).outcome, "PACKAGE_ACTIVATED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: later })).outcome, "ALREADY_ACTIVATED");
    assert.equal((await payOf(started.paymentId)).status, "SUCCEEDED");
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: started.paymentId } }), 1);
    assert.equal(await remaining(userA), 300);
    assert.equal((await anomaliesOf(started.paymentId)).length, 0);
  });

  test("תשלום שהתקבל אחרי ביטול: לא מופעל אוטומטית, חריגה מתועדת פעם אחת (גם בהתראות חוזרות ובמקביל)", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    await provider.cancelPayment(started.providerPaymentId!);
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider })).outcome, "PAYMENT_CANCELLED");

    const late = scripted(provider, new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: paidTx("LATE1") }]]));
    const results = await Promise.all(Array.from({ length: 4 }, () => pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: late, recheck: true })));
    assert.ok(results.every((r) => r.outcome === "PAYMENT_REVIEW"));
    assert.equal(await prisma.hoursPackage.count({}), 0);
    assert.equal((await payOf(started.paymentId)).status, "CANCELLED");
    const rows = await anomaliesOf(started.paymentId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "PAID_AFTER_CANCEL");
    assert.equal(rows[0].transactionIds, "LATE1");
    assert.equal(rows[0].status, "OPEN");
    // אין SMTP בסביבת הבדיקות: ההתראה לא נשלחה, הכשל נרשם, ויישלח בניסיון הבא
    assert.equal(rows[0].alertSentAt, null);
    assert.equal(rows[0].lastAlertError, "email_not_configured");
  });

  test("חיוב מרובה לאותה רכישה: חבילה אחת בלבד וחריגה אחת, גם באימות מקביל מהדפדפן ומההתראה", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const twice = scripted(provider, new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: paidTx("A1", "B2") }]]));
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: twice, recheck: i % 2 === 0 }))
    );
    assert.equal(results.filter((r) => r.outcome === "PACKAGE_ACTIVATED").length, 1);
    assert.ok(results.every((r) => r.outcome === "PACKAGE_ACTIVATED" || r.outcome === "ALREADY_ACTIVATED"));
    assert.equal(await prisma.hoursPackage.count({}), 1);
    assert.equal(await remaining(userA), 300);
    const rows = await anomaliesOf(started.paymentId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "MULTIPLE_PAID");
    assert.equal(rows[0].transactionIds, "A1,B2");
    assert.equal(rows[0].paidAgorot, 60000);
  });

  test("חיוב מרובה, ברצף (דפדפן ואז התראות): הפעלה אחת, חריגה אחת עם שתי העסקאות", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const twice = scripted(provider, new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: paidTx("A1", "B2") }]]));
    const outcomes = [];
    for (const recheck of [false, true, true, false]) {
      outcomes.push((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: twice, recheck })).outcome);
    }
    assert.deepEqual(outcomes, ["PACKAGE_ACTIVATED", "ALREADY_ACTIVATED", "ALREADY_ACTIVATED", "ALREADY_ACTIVATED"]);
    assert.equal(await prisma.hoursPackage.count({}), 1);
    assert.equal(await remaining(userA), 300);
    const rows = await anomaliesOf(started.paymentId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "MULTIPLE_PAID");
    assert.equal(rows[0].transactionIds, "A1,B2");
  });

  test("חיוב נוסף שמגיע אחרי שהחבילה כבר הופעלה: מזוהה בהתראה (recheck) ולא מזכה שוב", async () => {
    const { started } = await buy(userA, 5);
    const second = scripted(provider, new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: paidTx("A1", "B2") }]]));
    // בדיקה מהדפדפן (בלי recheck) אינה פונה שוב לספק
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: second })).outcome, "ALREADY_ACTIVATED");
    assert.equal((await anomaliesOf(started.paymentId)).length, 0);
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: second, recheck: true })).outcome, "ALREADY_ACTIVATED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: second, recheck: true })).outcome, "ALREADY_ACTIVATED");
    assert.equal(await prisma.hoursPackage.count({}), 1);
    assert.equal(await remaining(userA), 300);
    assert.equal((await anomaliesOf(started.paymentId)).length, 1);
  });

  test("החזר אצל הספק (6) על רכישה שטרם הופעלה: לא מופעלת למרות עסקה ששולמה, וחריגה מתועדת", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const refunded = scripted(
      provider,
      new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: paidTx("A1"), refundObserved: true, refundTransactions: paidTx("R1") }]])
    );
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: refunded })).outcome, "PAYMENT_REVIEW");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: refunded, recheck: true })).outcome, "PAYMENT_REVIEW");
    assert.equal(await prisma.hoursPackage.count({}), 0);
    assert.equal((await payOf(started.paymentId)).status, "PENDING");
    const rows = await anomaliesOf(started.paymentId);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "REFUNDED");
    assert.equal(rows[0].transactionIds, "R1");
  });

  test("החזר אצל הספק אחרי שהחבילה הופעלה: מזוהה בהתראה ומסומן, השעות לא יורדות אוטומטית; החזר של המערכת עצמה אינו חריגה", async () => {
    const { started } = await buy(userA, 5);
    const refunded = scripted(
      provider,
      new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: paidTx("A1"), refundObserved: true, refundTransactions: paidTx("R1") }]])
    );
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: refunded, recheck: true })).outcome, "ALREADY_ACTIVATED");
    assert.equal(await remaining(userA), 300);
    assert.equal((await anomaliesOf(started.paymentId)).map((a) => a.kind).join(), "REFUNDED");

    const own = await buy(userA, 5);
    await prisma.refund.create({ data: { paymentId: own.started.paymentId, amountAgorot: 30000, status: "SUCCEEDED", idempotencyKey: `test-refund-${nextKey()}` } });
    const ownRefund = scripted(provider, new Map([[own.started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 30000, refundedAgorot: 30000 }]]));
    await pkgs.finalizePackagePayment({ paymentId: own.started.paymentId, provider: ownRefund, recheck: true });
    assert.equal((await anomaliesOf(own.started.paymentId)).length, 0);
  });

  test("תשלום בסכום שגוי דרך ספק שמדווח עסקאות: לא מופעל והרכישה נשארת ממתינה", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const wrong = scripted(provider, new Map([[started.providerPaymentId!, { status: "SUCCEEDED" as const, amountAgorot: 25000, paidTransactions: [{ transactionId: "W1", amountAgorot: 25000 }] }]]));
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: wrong })).outcome, "AMOUNT_MISMATCH");
    assert.equal(await prisma.hoursPackage.count({}), 0);
    assert.equal((await payOf(started.paymentId)).status, "PENDING");
  });

  test("אי אפשר לעקוף: סכום שהוספק לא תואם למה שהספק בפועל אישר אינו מפעיל חבילה, ותשלום לא אמיתי לא יוצר יתרה", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: nextKey(), provider });
    await provider.completeCheckout(started.providerPaymentId!, "success");
    // השורה אצלנו שונתה אחרי שהספק כבר אישר סכום אחר (הספק זוכר את הסכום המקורי מרגע פתיחת התשלום): לא מפעילים
    await prisma.payment.update({ where: { id: started.paymentId }, data: { amountAgorot: 30000 } });
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider })).outcome, "AMOUNT_MISMATCH");
    assert.equal(await prisma.hoursPackage.count({}), 0);
    await prisma.payment.update({ where: { id: started.paymentId }, data: { amountAgorot: 100000 } });

    // תשלום sandbox לא נפתר מול ספק אחר
    await prisma.payment.update({ where: { id: started.paymentId }, data: { environment: "LIVE" } });
    await assert.rejects(() => pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider }), { code: "INVALID" });
    await prisma.payment.update({ where: { id: started.paymentId }, data: { environment: "SANDBOX" } });

    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider })).outcome, "PACKAGE_ACTIVATED");

    // כישלון זמני בין אישור הספק ליצירת החבילה: שום דבר לא אבד וניסיון חוזר משלים
    const s2 = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    await provider.completeCheckout(s2.providerPaymentId!, "success");
    await assert.rejects(
      () => pkgs.finalizePackagePayment({ paymentId: s2.paymentId, provider, beforeApply: async () => { throw new Error("db blip"); } }),
      /db blip/
    );
    assert.equal((await payOf(s2.paymentId)).status, "PENDING");
    const rec = await svc.reconcilePendingPayments({ provider, olderThanMs: 0 });
    assert.deepEqual(rec.errors, []);
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), 2);
  });

  test("שינוי מחיר קטלוג (ע\"י מנהל) בין פתיחת רכישת חבילה לאישורה: התשלום שהלקוח כבר שילם ממשיך להפעיל את החבילה במחיר שאושר, ולא נחסם כ-AMOUNT_MISMATCH", async () => {
    const before5 = HOURS_PACKAGES.find((p) => p.hours === 5)!.priceAgorot; // 30000 (300 ₪)
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    assert.equal(started.amountAgorot, before5);
    await provider.completeCheckout(started.providerPaymentId!, "success");

    // המנהל משנה את מחיר כרטיסיית 5 השעות תוך כדי שהתשלום כבר פתוח ואושר אצל הספק
    await setCardPrice(5, 99900);

    const res = await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider });
    assert.equal(res.outcome, "PACKAGE_ACTIVATED", "שינוי מחיר בקטלוג לא אמור לחסום תשלום שכבר נפתח ושולם");
    const pkg = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: res.packageId } });
    assert.equal(pkg.pricePaidAgorot, before5, "המחיר שנשמר הוא זה שאושר ושולם, לא המחיר החדש בקטלוג");
    assert.equal(pkg.hours, 5);
    assert.equal((await payOf(started.paymentId)).amountAgorot, before5, "סכום התשלום עצמו לא משתנה בדיעבד");

    // הקטלוג עצמו עודכן, וישמש רכישות עתידיות בלבד
    assert.equal((await cardPrice(5)), 99900);

    // משחזרים את הקטלוג כדי לא להשפיע על בדיקות אחרות באותו קובץ (הטבלה גלובלית ואינה מתאפסת ב-wipe לכל בדיקה)
    await setCardPrice(5, before5);
  });

  // ───────────── חדר סדנאות: מחיר כפול וכרטיסיות נפרדות ─────────────

  test("חדר סדנאות: הצעת מחיר בכפול מחדר רגיל, וכרטיסיית 5/10/20 שעות בסדנאות היא כפולה מהרגילה", async () => {
    const regularHold = await hold(userA, "ROOM3", 9);
    const workshopHold = await extraHold(userA, "WORKSHOP", 11);
    const rq = await svc.quoteHold({ appointmentId: regularHold.id, userId: userA, useBalance: false });
    const wq = await svc.quoteHold({ appointmentId: workshopHold.id, userId: userA, useBalance: false });
    assert.equal(rq.cashAgorot, HOURLY_AGOROT);
    assert.equal(wq.cashAgorot, 2 * HOURLY_AGOROT);
    assert.equal(wq.fullPriceAgorot, 2 * rq.fullPriceAgorot);

    const cards = await prisma.packageCatalogItem.findMany({ where: { active: true }, orderBy: { hours: "asc" } });
    const list = (workshop: boolean, times: number) => cards.filter((c) => c.workshop === workshop).map((c) => [c.hours, c.priceAgorot * times]);
    assert.deepEqual(list(true, 1), list(false, 2));
  });

  test("רכישת כרטיסיית סדנאות: משולמת במחיר הכפול ויוצרת כרטיסייה מסומנת, ללא השפעה על כרטיסייה רגילה", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, workshop: true, clientKey: nextKey(), provider });
    assert.equal(started.workshop, true);
    assert.equal(started.amountAgorot, 2 * HOURS_PACKAGES.find((p) => p.hours === 5)!.priceAgorot);
    await provider.completeCheckout(started.providerPaymentId!, "success");
    const res = await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider });
    assert.equal(res.outcome, "PACKAGE_ACTIVATED");
    const pkg = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: res.packageId } });
    assert.deepEqual([pkg.workshop, pkg.hours, pkg.minutesRemaining, pkg.pricePaidAgorot], [true, 5, 300, started.amountAgorot]);

    const regular = await buy(userA, 5);
    const regularPkg = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: regular.res.packageId } });
    assert.equal(regularPkg.workshop, false);
    assert.equal(regularPkg.pricePaidAgorot * 2, pkg.pricePaidAgorot);
  });

  test("יתרות לא חוצות סוגים: כרטיסיית סדנאות לא מכסה חדר רגיל, וכרטיסייה רגילה לא מכסה חדר סדנאות", async () => {
    await prisma.hoursPackage.create({
      data: { userId: userA, hours: 5, workshop: true, pricePaidAgorot: 60000, minutesTotal: 300, minutesRemaining: 300, expiresAt: new Date(Date.now() + 365 * DAY) },
    });
    const regularHold = await hold(userA, "ROOM3", 9);
    const q1 = await svc.quoteHold({ appointmentId: regularHold.id, userId: userA });
    assert.deepEqual([q1.packageMinutes, q1.cashAgorot], [0, HOURLY_AGOROT], "כרטיסיית סדנאות אינה מנוצלת בחדר רגיל");
    await assert.rejects(() => confirmFromBalance(userA, regularHold.id), { code: "INSUFFICIENT_BALANCE" });

    const workshopHold = await extraHold(userA, "WORKSHOP", 11);
    const q2 = await svc.quoteHold({ appointmentId: workshopHold.id, userId: userA });
    assert.deepEqual([q2.packageMinutes, q2.cashAgorot, q2.fullyCoveredByBalance], [60, 0, true]);
    await confirmFromBalance(userA, workshopHold.id);
    assert.equal(await remaining(userA), 240);

    // והפוך: יתרה רגילה בלבד לא מכסה חדר סדנאות
    await wipe();
    await seedPackage(userB, 300);
    const wh = await hold(userB, "WORKSHOP", 13);
    const q3 = await svc.quoteHold({ appointmentId: wh.id, userId: userB });
    assert.deepEqual([q3.packageMinutes, q3.cashAgorot], [0, 2 * HOURLY_AGOROT]);
    await assert.rejects(() => confirmFromBalance(userB, wh.id), { code: "INSUFFICIENT_BALANCE" });
  });

  test("ביטול הזמנת סדנאות שנוצלה מכרטיסייה שפגה יוצר זיכוי סדנאות (לא זיכוי רגיל)", async () => {
    const expiringSoon = new Date(Date.now() + 2 * 3_600_000);
    await prisma.hoursPackage.create({
      data: { userId: userA, hours: 5, workshop: true, pricePaidAgorot: 60000, minutesTotal: 300, minutesRemaining: 300, expiresAt: expiringSoon },
    });
    const h = await hold(userA, "WORKSHOP", 11);
    await confirmFromBalance(userA, h.id);
    const after = new Date(expiringSoon.getTime() + 3_600_000);
    await prisma.$transaction(async (tx: any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      await (await import("@/lib/payments/shared")).lockUserBalances(tx, userA);
      await bal.restoreAppointmentBalance(tx, { userId: userA, appointmentId: h.id, now: after });
    });
    const credit = await prisma.credit.findFirstOrThrow({ where: { userId: userA } });
    assert.equal(credit.workshop, true);
    assert.equal(credit.minutesRemaining, 60);
  });

  // ───────────── ניצול יתרות ─────────────

  test("הזמנה מתחילה בהחזקה גם כשהיא מכוסה מהיתרה, ואין ניכוי עד האישור", async () => {
    await seedPackage(userA, 300);
    const h = await hold(userA, "ROOM3", 10);
    assert.equal(h.status, "PENDING_PAYMENT");
    assert.ok(h.holdExpiresAt);
    assert.equal(await remaining(userA), 300, "יצירת החזקה לא מנכה דקות");
    await assert.rejects(() => hold(userB, "ROOM3", 10), booking.BookingError);

    const quote = await svc.quoteHold({ appointmentId: h.id, userId: userA });
    assert.deepEqual([quote.packageMinutes, quote.cashAgorot, quote.fullyCoveredByBalance], [60, 0, true]);
    assert.equal(await remaining(userA), 300, "הצעת מחיר לא מנכה");
    // תשלום בכסף לא נפתח כשהיתרה מכסה הכול
    await assert.rejects(() => svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider }), { code: "INVALID" });

    const res = await confirmFromBalance(userA, h.id);
    assert.equal(res.outcome, "CONFIRMED");
    const appt = await apptOf(h.id);
    assert.equal(appt.status, "CONFIRMED");
    assert.equal(appt.paymentStatus, "PAID");
    assert.equal(appt.paidFromBalanceMinutes, 60);
    assert.equal(appt.paidCashAgorot, 0);
    assert.equal(appt.holdExpiresAt, null);
    assert.equal(await remaining(userA), 240);
    const [pu] = await usageOf(h.id);
    assert.deepEqual(pu.map((u) => [u.kind, u.minutes]), [["CONSUME", 60]]);
    assert.equal(await prisma.payment.count({}), 0, "לא נוצר תשלום בכסף");
  });

  test("ניצול לפי דקות: ניכויים חלקיים מצטברים", async () => {
    await seedPackage(userA, 300);
    const a = await hold(userA, "ROOM3", 9, 15);
    await confirmFromBalance(userA, a.id);
    assert.equal(await remaining(userA), 285);
    const b = await hold(userA, "ROOM3", 10, 45);
    await confirmFromBalance(userA, b.id);
    assert.equal(await remaining(userA), 240);
    assert.equal(pricing.regularPriceAgorot(15, HOURLY_AGOROT), 1875);
  });

  test("החבילה שפוקעת ראשונה מנוצלת ראשונה (וגם זיכוי שפוקע ראשון)", async () => {
    const late = await seedPackage(userA, 300, new Date(Date.now() + 300 * DAY));
    const soon = await seedPackage(userA, 45, new Date(Date.now() + 30 * DAY));
    const h = await hold(userA, "ROOM3", 10);
    await confirmFromBalance(userA, h.id);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: soon.id } })).minutesRemaining, 0);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: late.id } })).minutesRemaining, 285);
    const [pu] = await usageOf(h.id);
    assert.deepEqual(pu.map((u) => u.minutes).sort((x, y) => x - y), [15, 45]);

    // זיכוי שפוקע לפני החבילה מנוצל קודם
    const credit = await seedCredit(userA, 30, new Date(Date.now() + 10 * DAY));
    const h2 = await hold(userA, "ROOM4", 10);
    await confirmFromBalance(userA, h2.id);
    assert.equal((await prisma.credit.findUniqueOrThrow({ where: { id: credit.id } })).minutesRemaining, 0);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: late.id } })).minutesRemaining, 255);
    const [, cu] = await usageOf(h2.id);
    assert.deepEqual(cu.map((u) => [u.kind, u.minutes]), [["CONSUME", 30]]);
  });

  test("חבילה שפג תוקפה אינה ניתנת לניצול", async () => {
    await seedPackage(userA, 600, new Date(Date.now() - 1000));
    const h = await hold(userA, "ROOM3", 10);
    const quote = await svc.quoteHold({ appointmentId: h.id, userId: userA });
    assert.deepEqual([quote.packageMinutes, quote.cashAgorot], [0, 7500]);
    await assert.rejects(() => confirmFromBalance(userA, h.id), { code: "INSUFFICIENT_BALANCE" });
    assert.equal(await remaining(userA), 600);
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");
  });

  test("יתרה של משתמש אחר אינה ניתנת לשימוש, ואי אפשר לאשר הזמנה של אחר", async () => {
    await seedPackage(userA, 300);
    const hB = await hold(userB, "ROOM3", 10);
    await assert.rejects(() => confirmFromBalance(userB, hB.id), { code: "INSUFFICIENT_BALANCE" });
    const hA = await hold(userA, "ROOM4", 10);
    await assert.rejects(() => confirmFromBalance(userB, hA.id), { code: "NOT_FOUND" });
    assert.equal((await svc.quoteHold({ appointmentId: hB.id, userId: userB })).packageMinutes, 0);
    assert.equal(await remaining(userA), 300);
  });

  test("אישור מיתרה אחרי פקיעת ההחזקה: אין ניכוי ואין אישור", async () => {
    await seedPackage(userA, 300);
    const h = await hold(userA, "ROOM3", 10);
    await assert.rejects(() => confirmFromBalance(userA, h.id, new Date(Date.now() + 11 * MIN)), { code: "EXPIRED" });
    assert.equal(await remaining(userA), 300);
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");
  });

  test("שתי הזמנות מקבילות על אותה יתרה: רק מה שהיתרה מכסה מאושר, בלי יתרה שלילית ובלי ניכוי כפול", async () => {
    for (let round = 0; round < 6; round++) {
      await wipe();
      await seedPackage(userA, 60);
      const h1 = await hold(userA, "ROOM3", 10);
      const h2 = await extraHold(userA, "ROOM4", 10);
      const results = await Promise.allSettled([confirmFromBalance(userA, h1.id), confirmFromBalance(userA, h2.id)]);
      const ok = results.filter((r) => r.status === "fulfilled");
      const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
      assert.equal(ok.length, 1, `סבב ${round}`);
      assert.equal(rejected.length, 1);
      assert.equal(rejected[0].reason.code, "INSUFFICIENT_BALANCE");
      assert.equal(await remaining(userA), 0);
      const used = await prisma.packageUsage.aggregate({ _sum: { minutes: true }, where: { kind: "CONSUME" } });
      assert.equal(used._sum.minutes, 60);
      assert.equal(await prisma.appointment.count({ where: { status: "CONFIRMED" } }), 1);
    }
    // יתרה מספקת לשתיים: שתיהן מצליחות
    await wipe();
    await seedPackage(userA, 120);
    const a = await hold(userA, "ROOM3", 10);
    const b = await extraHold(userA, "ROOM4", 10);
    const both = await Promise.allSettled([confirmFromBalance(userA, a.id), confirmFromBalance(userA, b.id)]);
    assert.ok(both.every((r) => r.status === "fulfilled"));
    assert.equal(await remaining(userA), 0);
  });

  test("אישור כפול/מקביל של אותה הזמנה מיתרה מנכה פעם אחת", async () => {
    await seedPackage(userA, 300);
    const h = await hold(userA, "ROOM3", 10);
    const results = await Promise.allSettled(Array.from({ length: 6 }, () => confirmFromBalance(userA, h.id)));
    assert.ok(results.every((r) => r.status === "fulfilled"), String(results.map((r) => r.status === "rejected" && r.reason)));
    assert.equal(await remaining(userA), 240);
    const [pu] = await usageOf(h.id);
    assert.equal(pu.length, 1);
  });

  test("אילוצי מסד: אין יתרה שלילית ואין ניצול/החזרה כפולים לאותה הזמנה", async () => {
    const pkg = await seedPackage(userA, 60);
    await assert.rejects(() => prisma.hoursPackage.update({ where: { id: pkg.id }, data: { minutesRemaining: -15 } }), /check|constraint/i);
    await assert.rejects(() => prisma.hoursPackage.update({ where: { id: pkg.id }, data: { minutesRemaining: 75 } }), /check|constraint/i);
    const h = await hold(userA, "ROOM3", 10);
    await confirmFromBalance(userA, h.id);
    await assert.rejects(
      () => prisma.packageUsage.create({ data: { packageId: pkg.id, kind: "CONSUME", minutes: 15, appointmentId: h.id } }),
      /Unique|unique/
    );
  });

  // ───────────── תשלום משולב ─────────────

  test("תשלום משולב: 30 דקות מחבילה ו-37.5 ₪ בכסף, והניכוי רק אחרי שהתשלום אומת", async () => {
    await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10);
    const quote = await svc.quoteHold({ appointmentId: h.id, userId: userA });
    assert.deepEqual([quote.packageMinutes, quote.cashAgorot, quote.fullyCoveredByBalance], [30, 3750, false]);

    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    assert.equal(started.amountAgorot, 3750);
    assert.equal(started.packageMinutes, 30);
    const pay = await payOf(started.paymentId);
    assert.deepEqual([pay.amountAgorot, pay.packageMinutes], [3750, 30]);
    assert.equal(await remaining(userA), 30, "לפני אימות התשלום לא מנכים");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "PENDING");
    assert.equal(await remaining(userA), 30);

    await provider.completeCheckout(started.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "CONFIRMED");

    assert.equal(await remaining(userA), 0);
    const appt = await apptOf(h.id);
    assert.deepEqual([appt.status, appt.paymentStatus, appt.paidFromBalanceMinutes, appt.paidCashAgorot], ["CONFIRMED", "PAID", 30, 3750]);
    const [pu] = await usageOf(h.id);
    assert.deepEqual(pu.map((u) => [u.kind, u.minutes]), [["CONSUME", 30]]);
    // אימות חוזר/כפול לא מנכה שוב
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "ALREADY_CONFIRMED");
    assert.equal(await remaining(userA), 0);
    assert.equal(await prisma.packageUsage.count({}), 1);
  });

  test("תשלום משולב שנכשל: לא מאושרת הזמנה ולא מנוכות דקות; ניסיון חוזר מצליח", async () => {
    await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    await provider.completeCheckout(started.providerPaymentId, "failure");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider })).outcome, "PAYMENT_FAILED");
    assert.equal(await remaining(userA), 30);
    assert.equal(await prisma.packageUsage.count({}), 0);
    assert.equal((await apptOf(h.id)).status, "PENDING_PAYMENT");

    const retry = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    assert.notEqual(retry.paymentId, started.paymentId);
    await provider.completeCheckout(retry.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: retry.paymentId, provider })).outcome, "CONFIRMED");
    assert.equal(await remaining(userA), 0);
  });

  test("תשלום משולב שהצליח אחרי פקיעת ההחזקה: החזר כספי, בלי ניכוי דקות ובלי אישור", async () => {
    await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    await provider.completeCheckout(started.providerPaymentId, "success");

    const res = await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider, now: new Date(Date.now() + 11 * MIN) });
    assert.equal(res.outcome, "LATE_REFUNDED");
    assert.equal(await remaining(userA), 30);
    assert.equal(await prisma.packageUsage.count({}), 0);
    assert.equal((await apptOf(h.id)).status, "CANCELLED");
    const refunds = await prisma.refund.findMany({ where: { paymentId: started.paymentId } });
    assert.deepEqual(refunds.map((r) => [r.status, r.amountAgorot]), [["SUCCEEDED", 3750]]);
  });

  test("אימות תשלום משולב מקביל לאישור מיתרה על אותה יתרה: רק אחד מנצל אותה, והשני לא מאבד כסף", async () => {
    for (let round = 0; round < 6; round++) {
      await wipe();
      provider = newProvider();
      await seedPackage(userA, 30);
      const combined = await hold(userA, "ROOM3", 10, 60); // 30 מהיתרה + 37.5 ₪
      const started = await svc.startBookingPayment({ appointmentId: combined.id, userId: userA, provider });
      assert.equal(started.packageMinutes, 30);
      await provider.completeCheckout(started.providerPaymentId, "success");
      const other = await extraHold(userA, "ROOM4", 10, 30); // מכוסה במלואה מאותה יתרה

      const [fin, conf] = await Promise.allSettled([
        svc.finalizeBookingPayment({ paymentId: started.paymentId, provider }),
        confirmFromBalance(userA, other.id),
      ]);
      assert.equal(await remaining(userA), 0, "הכול נוצל פעם אחת");
      const used = await prisma.packageUsage.aggregate({ _sum: { minutes: true }, where: { kind: "CONSUME" } });
      assert.equal(used._sum.minutes, 30, `סבב ${round}: ניכוי יחיד`);
      assert.equal(fin.status, "fulfilled");
      const combinedWon = (fin as PromiseFulfilledResult<{ outcome: string }>).value.outcome === "CONFIRMED";
      if (combinedWon) {
        assert.equal(conf.status, "rejected");
        assert.equal((conf as PromiseRejectedResult).reason.code, "INSUFFICIENT_BALANCE");
        assert.equal((await apptOf(other.id)).status, "PENDING_PAYMENT");
        assert.equal(await prisma.refund.count({}), 0);
      } else {
        assert.equal((fin as PromiseFulfilledResult<{ outcome: string }>).value.outcome, "BALANCE_CHANGED_REFUNDED");
        assert.equal(conf.status, "fulfilled");
        assert.equal((await apptOf(combined.id)).status, "CANCELLED");
        assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 3750);
      }
    }
  });

  test("שינוי יתרה בזמן התשלום: הכסף מוחזר, ההזמנה מבוטלת, בלי ניכוי חלקי ובלי יתרה שלילית", async () => {
    await seedPackage(userA, 30);
    const combined = await hold(userA, "ROOM3", 10, 60); // 30 מהיתרה + 37.5 ₪
    const started = await svc.startBookingPayment({ appointmentId: combined.id, userId: userA, provider });
    assert.equal(started.packageMinutes, 30);

    // בזמן שהלקוח במסך התשלום, הזמנה אחרת מנצלת את כל היתרה
    const other = await extraHold(userA, "ROOM4", 10, 30);
    assert.equal((await confirmFromBalance(userA, other.id)).outcome, "CONFIRMED");
    assert.equal(await remaining(userA), 0);

    await provider.completeCheckout(started.providerPaymentId, "success");
    const res = await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    assert.equal(res.outcome, "BALANCE_CHANGED_REFUNDED");
    assert.equal(await remaining(userA), 0, "לא נוצרה יתרה שלילית");
    assert.equal((await apptOf(combined.id)).status, "CANCELLED");
    assert.equal((await apptOf(other.id)).status, "CONFIRMED");
    assert.equal(await prisma.packageUsage.count({ where: { appointmentId: combined.id } }), 0);
    const refund = await prisma.refund.findFirstOrThrow({ where: { paymentId: started.paymentId } });
    assert.deepEqual([refund.status, refund.amountAgorot], ["SUCCEEDED", 3750]);
  });

  test("שינוי יתרה לפני התשלום: התוכנית מתעדכנת, התשלום הישן מבוטל ונפתח חדש בסכום הנכון", async () => {
    await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10, 60);
    const first = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    assert.deepEqual([first.amountAgorot, first.packageMinutes], [3750, 30]);

    const other = await extraHold(userA, "ROOM4", 10, 30);
    await confirmFromBalance(userA, other.id);

    const second = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    assert.notEqual(second.paymentId, first.paymentId);
    assert.deepEqual([second.amountAgorot, second.packageMinutes], [7500, 0]);
    assert.equal((await payOf(first.paymentId)).status, "CANCELLED");
    assert.equal((await provider.getPaymentStatus(first.providerPaymentId)).status, "CANCELLED");
    assert.equal(await prisma.payment.count({ where: { appointmentId: h.id, status: "PENDING" } }), 1);

    await provider.completeCheckout(second.providerPaymentId, "success");
    assert.equal((await svc.finalizeBookingPayment({ paymentId: second.paymentId, provider })).outcome, "CONFIRMED");
    assert.equal((await apptOf(h.id)).paidFromBalanceMinutes, 0);
  });

  test("מעבר מתשלום בכסף לתשלום מיתרה מבטל את התשלום הממתין", async () => {
    await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10, 30); // מכוסה במלואה
    // לקוח בלי שימוש ביתרה פותח תשלום בכסף, ואז עובר ליתרה
    const cash = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider, useBalance: false });
    assert.equal(cash.amountAgorot, 3750);
    await confirmFromBalance(userA, h.id);
    assert.equal((await payOf(cash.paymentId)).status, "CANCELLED");
    assert.equal(await remaining(userA), 0);
    assert.equal((await apptOf(h.id)).status, "CONFIRMED");
  });

  // ───────────── ביטולים והחזרת דקות ─────────────

  test("ביטול 24 שעות ומעלה מחזיר את הדקות לחבילה המקורית (בדיוק 24 שעות מזכה), בלי כפילות", async () => {
    const pkg = await seedPackage(userA, 300);
    const h = await hold(userA, "ROOM3", 10);
    await confirmFromBalance(userA, h.id);
    assert.equal(await remaining(userA), 240);

    const exactly24h = new Date(h.startTime.getTime() - 24 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: exactly24h });
    assert.equal(res.outcome, "MINUTES_RESTORED");
    assert.deepEqual([res.minutesRestored, res.creditedMinutes], [60, 0]);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 300);
    const [pu] = await usageOf(h.id);
    assert.deepEqual(pu.map((u) => u.kind).sort(), ["CONSUME", "RESTORE"]);
    assert.equal(await prisma.credit.count({}), 0);

    // החזר כפול נמנע: ביטול חוזר, אישור חריג ואפילו קריאה ישירה לא מחזירים שוב
    assert.equal((await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider })).outcome, "ALREADY_CANCELLED");
    const approvedAgain = await svc.approveCancellationRefund({ appointmentId: h.id, adminId, provider, now: exactly24h });
    assert.equal(approvedAgain.minutesRestored, 0);
    const again = await prisma.$transaction(async (tx) => {
      const { lockUserBalances } = await import("@/lib/payments/shared");
      await lockUserBalances(tx, userA);
      return bal.restoreAppointmentBalance(tx, { userId: userA, appointmentId: h.id, now: exactly24h });
    });
    assert.deepEqual([again.restoredMinutes, again.creditedMinutes], [0, 0]);
    assert.equal(await remaining(userA), 300);
    await assert.rejects(
      () => prisma.packageUsage.create({ data: { packageId: pkg.id, kind: "RESTORE", minutes: 60, appointmentId: h.id } }),
      /Unique|unique/
    );
  });

  test("ביטול הזמנה משולבת: הדקות חוזרות והכסף מוחזר, כל אחד בנפרד ופעם אחת", async () => {
    const pkg = await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    assert.equal(await remaining(userA), 0);

    const early = new Date(h.startTime.getTime() - 48 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: early });
    assert.equal(res.outcome, "REFUNDED");
    assert.equal(res.minutesRestored, 30);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 30);
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 3750);
    assert.equal(await prisma.refund.count({ where: { paymentId: started.paymentId } }), 1);
    assert.equal((await apptOf(h.id)).paymentStatus, "REFUNDED");
  });

  test("ביטול אחרי שהחבילה פגה: זיכוי נפרד ל-30 יום מהביטול, בלי להאריך את החבילה; הזיכוי מנוצל לפני תשלום", async () => {
    const pkg = await seedPackage(userA, 300, new Date(Date.now() + 30 * DAY));
    const h = await hold(userA, "ROOM3", 10);
    await confirmFromBalance(userA, h.id);

    // הביטול מתבצע אחרי שהחבילה פגה (כ-88 ימים קדימה)
    const cancelAt = new Date(h.startTime.getTime() - 48 * 3600_000);
    assert.ok(cancelAt.getTime() > pkg.expiresAt.getTime());
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: cancelAt });
    assert.equal(res.outcome, "MINUTES_RESTORED");
    assert.deepEqual([res.minutesRestored, res.creditedMinutes], [0, 60]);

    const after = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    assert.equal(after.minutesRemaining, 240, "החבילה שפגה לא מקבלת דקות");
    assert.equal(after.expiresAt.getTime(), pkg.expiresAt.getTime(), "התוקף לא הואר");

    const credit = await prisma.credit.findFirstOrThrow({ where: { userId: userA } });
    assert.equal(credit.minutesTotal, 60);
    assert.equal(credit.minutesRemaining, 60);
    assert.equal(credit.expiresAt.getTime(), policy.creditExpiry(cancelAt).getTime());
    assert.equal(credit.expiresAt.getTime() - cancelAt.getTime(), 30 * DAY);
    assert.equal(credit.sourceAppointmentId, h.id);
    const restore = await prisma.packageUsage.findFirstOrThrow({ where: { appointmentId: h.id, kind: "RESTORE" } });
    assert.equal(restore.convertedToCreditId, credit.id);

    // הזיכוי ניתן לניצול לפני תשלום רגיל
    const sources = await bal.loadUsableBalances(prisma, userA, cancelAt);
    const split = pricing.splitBookingPrice(60, sources.map(bal.toPackageBalance), cancelAt, HOURLY_AGOROT);
    assert.deepEqual([split.packageMinutes, split.regularPriceAgorot], [60, 0]);
  });

  test("ביטול בפחות מ-24 שעות: בלי החזר דקות או כסף; אישור חריג מנהל מחזיר פעם אחת", async () => {
    const pkg = await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });

    const late = new Date(h.startTime.getTime() - 23 * 3600_000);
    const res = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: late });
    assert.equal(res.outcome, "CANCELLED_NO_REFUND");
    assert.equal(res.minutesRestored, 0);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 0);
    assert.equal(await prisma.refund.count({}), 0);

    await assert.rejects(() => svc.approveCancellationRefund({ appointmentId: h.id, adminId: userB, provider }), { code: "FORBIDDEN" });
    const approved = await svc.approveCancellationRefund({ appointmentId: h.id, adminId, provider, now: late });
    assert.equal(approved.minutesRestored, 30);
    assert.equal(approved.refund?.amountAgorot, 3750);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 30);

    const second = await svc.approveCancellationRefund({ appointmentId: h.id, adminId, provider, now: late });
    assert.equal(second.minutesRestored, 0);
    assert.equal(await prisma.refund.count({}), 1);
    assert.equal((await provider.getPaymentStatus(started.providerPaymentId)).refundedAgorot, 3750);
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 30);
  });

  test("חריג מנהל בביטול: מנהל יכול להחזיר גם בביטול מאוחר, לקוח לא יכול להעניק לעצמו חריג", async () => {
    const pkg = await seedPackage(userA, 60);
    const h = await hold(userA, "ROOM3", 10);
    await confirmFromBalance(userA, h.id);
    const late = new Date(h.startTime.getTime() - 2 * 3600_000);

    const own = await svc.cancelBooking({ appointmentId: h.id, requester: { id: userA, role: "CLIENT" }, provider, now: late, adminException: true });
    assert.equal(own.outcome, "CANCELLED_NO_REFUND", "adminException מתעלמים ממנו כשהמבקש אינו מנהל");
    assert.equal((await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } })).minutesRemaining, 0);

    const h3 = await hold(userB, "ROOM3", 12);
    await seedPackage(userB, 60);
    await confirmFromBalance(userB, h3.id);
    const byAdmin = await svc.cancelBooking({ appointmentId: h3.id, requester: { id: adminId, role: "ADMIN" }, provider, now: new Date(h3.startTime.getTime() - 3600_000), adminException: true });
    assert.equal(byAdmin.outcome, "MINUTES_RESTORED");
    assert.equal(await remaining(userB), 60);
  });

  test("הזמנה מיתרה מבוטלת רק דרך מסלול הביטול עם החזרה, לא דרך המסלול הישן", async () => {
    await seedPackage(userA, 300);
    const h = await hold(userA, "ROOM3", 10);
    await confirmFromBalance(userA, h.id);
    await assert.rejects(() => booking.cancelAppointment(h.id, { id: userA, role: "CLIENT" }), /החזר/);
    assert.equal((await apptOf(h.id)).status, "CONFIRMED");
    assert.equal(await remaining(userA), 240);
  });

  // ───────────── חובות והזמנות מנהל ─────────────

  test("ביטול הזמנת מנהל עם חוב: מוקדם מבטל את החוב, מאוחר משאיר אותו, וחריג מנהל מוותר עליו", async () => {
    const mk = (hour: number) => svc.createAdminBookingWithDebt({ adminId, userId: userA, roomKey: "ROOM3", ...slot(hour) });

    const early = await mk(10);
    assert.equal(early.debt?.amountAgorot, 7500);
    const e = await svc.cancelBooking({
      appointmentId: early.appointment.id,
      requester: { id: userA, role: "CLIENT" },
      provider,
      now: new Date(early.appointment.startTime.getTime() - 24 * 3600_000),
    });
    assert.equal(e.outcome, "CANCELLED_NO_PAYMENT");
    assert.equal(e.debtWaived, true);
    const waived = await prisma.debt.findUniqueOrThrow({ where: { appointmentId: early.appointment.id } });
    assert.equal(waived.status, "WAIVED");
    assert.ok(waived.resolvedAt);

    const lateBooking = await mk(11);
    const l = await svc.cancelBooking({
      appointmentId: lateBooking.appointment.id,
      requester: { id: userA, role: "CLIENT" },
      provider,
      now: new Date(lateBooking.appointment.startTime.getTime() - 23 * 3600_000),
    });
    assert.equal(l.debtWaived, false);
    assert.equal((await prisma.debt.findUniqueOrThrow({ where: { appointmentId: lateBooking.appointment.id } })).status, "OPEN");

    // אישור חריג בלי ויתור על חוב: החוב נשאר; עם ויתור: מבוטל
    await assert.rejects(
      () => svc.approveCancellationRefund({ appointmentId: lateBooking.appointment.id, adminId, provider }),
      { code: "NOT_FOUND" }
    );
    const approved = await svc.approveCancellationRefund({ appointmentId: lateBooking.appointment.id, adminId, provider, waiveDebt: true });
    assert.equal(approved.debtWaived, true);
    const resolved = await prisma.debt.findUniqueOrThrow({ where: { appointmentId: lateBooking.appointment.id } });
    assert.deepEqual([resolved.status, resolved.resolvedById], ["WAIVED", adminId]);

    // חוב ששולם לא משתנה בביטול
    const third = await mk(12);
    const thirdDebt = await prisma.debt.findUniqueOrThrow({ where: { appointmentId: third.appointment.id } });
    await prisma.debt.update({ where: { appointmentId: third.appointment.id }, data: { status: "PAID", paidAgorot: thirdDebt.amountAgorot } });
    await svc.cancelBooking({ appointmentId: third.appointment.id, requester: { id: adminId, role: "ADMIN" }, provider, now: new Date(third.appointment.startTime.getTime() - 48 * 3600_000) });
    assert.equal((await prisma.debt.findUniqueOrThrow({ where: { appointmentId: third.appointment.id } })).status, "PAID");
  });

  test("חוב פתוח אינו חוסם הזמנות חדשות של הלקוח", async () => {
    await svc.createAdminBookingWithDebt({ adminId, userId: userA, roomKey: "ROOM3", ...slot(10) });
    const h = await hold(userA, "ROOM4", 10);
    assert.equal(h.status, "PENDING_PAYMENT");
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userA } })).status, "APPROVED");
  });

  // ───────────── רגרסיה ─────────────

  test("רגרסיה: createAppointment ממשיך לאשר מיד גם ללקוח עם יתרה, ולא נוגע בה", async () => {
    await seedPackage(userA, 300);
    const appt = await booking.createAppointment({ userId: userA, roomKey: "ROOM3", ...slot(10), source: "WEB" });
    assert.equal(appt.status, "CONFIRMED");
    assert.equal(appt.paymentStatus, "NOT_REQUIRED");
    assert.equal(appt.paidFromBalanceMinutes, 0);
    assert.equal(await remaining(userA), 300);
    assert.equal(await prisma.packageUsage.count({}), 0);
    await assert.rejects(() => hold(userB, "ROOM3", 10), booking.BookingError);
    const cancelled = await booking.cancelAppointment(appt.id, { id: userA, role: "CLIENT" });
    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(await remaining(userA), 300);
  });

  test("מקביליות: 8 אישורים מיתרה לאותו חדר ושעה, בדיוק אחד מצליח וניכוי יחיד", async () => {
    await seedPackage(userA, 600);
    await seedPackage(userB, 600);
    const holdA = await hold(userA, "ROOM3", 10);
    const results = await Promise.allSettled([
      ...Array.from({ length: 4 }, () => confirmFromBalance(userA, holdA.id)),
      ...Array.from({ length: 4 }, () => hold(userB, "ROOM3", 10)),
    ]);
    assert.equal(results.slice(4).filter((r) => r.status === "fulfilled").length, 0, "החזקה פעילה חוסמת");
    assert.equal(await remaining(userA), 540);
    assert.equal(await remaining(userB), 600);
  });

  // ───────────── שלב E: בקשות ביטול חבילה ─────────────

  test("בקשת ביטול חבילה: נרשמת על שם המשתמש, לא מבטלת ולא מחזירה כסף, ולא משנה את החבילה", async () => {
    const pkg = await seedPackage(userA, 300);
    const before = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    const res = await pkgs.requestPackageCancellation({ userId: userA, packageId: pkg.id, reason: "  שינוי תוכניות  " });
    assert.equal(res.status, "PENDING");

    const row = await prisma.packageCancellationRequest.findUniqueOrThrow({ where: { id: res.id } });
    assert.deepEqual([row.userId, row.packageId, row.reason, row.status], [userA, pkg.id, "שינוי תוכניות", "PENDING"]);
    assert.ok(row.createdAt);
    assert.equal(row.decidedAt, null);

    const after = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: pkg.id } });
    assert.deepEqual(
      [after.minutesRemaining, after.minutesTotal, after.expiresAt.getTime()],
      [before.minutesRemaining, before.minutesTotal, before.expiresAt.getTime()]
    );
    assert.equal(await prisma.refund.count({}), 0);
    // החבילה נשארת בשימוש עד להחלטת מנהל
    const h = await hold(userA, "ROOM3", 10);
    assert.equal((await confirmFromBalance(userA, h.id)).outcome, "CONFIRMED");
    assert.equal(await remaining(userA), 240);

    const view = await views.getBalanceView(userA);
    assert.equal(view.packages[0].cancellationRequest?.status, "PENDING");
  });

  test("בקשת ביטול כפולה: רק בקשה פתוחה אחת לחבילה, גם במקביל; אחרי דחייה אפשר שוב, אחרי אישור לא", async () => {
    const pkg = await seedPackage(userA, 300);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => pkgs.requestPackageCancellation({ userId: userA, packageId: pkg.id }))
    );
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    assert.ok(rejected.every((r) => r.reason.code === "CONFLICT"));
    assert.equal(await prisma.packageCancellationRequest.count({}), 1);

    await prisma.packageCancellationRequest.updateMany({ data: { status: "REJECTED", decidedAt: new Date(), decidedById: adminId } });
    const again = await pkgs.requestPackageCancellation({ userId: userA, packageId: pkg.id });
    assert.equal(again.status, "PENDING");
    assert.equal(await prisma.packageCancellationRequest.count({}), 2);

    await prisma.packageCancellationRequest.updateMany({ where: { status: "PENDING" }, data: { status: "APPROVED" } });
    await assert.rejects(() => pkgs.requestPackageCancellation({ userId: userA, packageId: pkg.id }), { code: "CONFLICT" });
  });

  test("בקשת ביטול: חבילה של אחר, מנהל, חבילה שפגה/נוצלה, וסיבה ארוכה", async () => {
    const pkgA = await seedPackage(userA, 300);
    await assert.rejects(() => pkgs.requestPackageCancellation({ userId: userB, packageId: pkgA.id }), { code: "NOT_FOUND" });
    await assert.rejects(() => pkgs.requestPackageCancellation({ userId: adminId, packageId: pkgA.id }), { code: "FORBIDDEN" });
    await assert.rejects(() => pkgs.requestPackageCancellation({ userId: userA, packageId: "nope" }), { code: "NOT_FOUND" });
    const expired = await seedPackage(userA, 300, new Date(Date.now() - 1000));
    await assert.rejects(() => pkgs.requestPackageCancellation({ userId: userA, packageId: expired.id }), { code: "INVALID" });
    const empty = await seedPackage(userA, 0);
    await assert.rejects(() => pkgs.requestPackageCancellation({ userId: userA, packageId: empty.id }), { code: "INVALID" });

    const long = await pkgs.requestPackageCancellation({ userId: userA, packageId: pkgA.id, reason: "א".repeat(900) });
    assert.equal((await prisma.packageCancellationRequest.findUniqueOrThrow({ where: { id: long.id } })).reason?.length, 500);
    assert.equal(await prisma.packageCancellationRequest.count({ where: { userId: { not: userA } } }), 0);
  });

  // ───────────── שלב E: תצוגות (יתרה, החזקה, היסטוריה) ─────────────

  test("תצוגת יתרה: סכום מחושב בשרת, חבילות שפג תוקפן בנפרד, זיכויים, ורק נתוני המשתמש", async () => {
    await seedPackage(userA, 300, new Date(Date.now() + 100 * DAY));
    await seedPackage(userA, 120, new Date(Date.now() + 10 * DAY));
    await seedPackage(userA, 0, new Date(Date.now() + 50 * DAY)); // נוצלה במלואה
    const expired = await seedPackage(userA, 90, new Date(Date.now() - DAY)); // פגה עם יתרה שלא נוצלה
    await seedCredit(userA, 30, new Date(Date.now() + 20 * DAY));
    await seedCredit(userA, 45, new Date(Date.now() - DAY)); // זיכוי שפג
    await seedPackage(userB, 999);

    const v = await views.getBalanceView(userA);
    assert.equal(v.totalMinutes, 300 + 120 + 30, "החבילה שפגה והזיכוי שפג אינם ביתרה");
    assert.deepEqual(v.packages.map((p) => p.minutesRemaining), [120, 300], "לפי סדר הניצול: הפוקעת ראשונה קודם");
    assert.equal(v.exhaustedPackages.length, 1);
    assert.deepEqual(v.expiredPackages.map((p) => [p.id, p.minutesRemaining]), [[expired.id, 90]]);
    assert.deepEqual([v.credits.length, v.expiredCredits.length], [1, 1]);
    assert.ok(v.packages.every((p) => p.pricePaidAgorot > 0 && p.purchasedAt && p.expiresAt));
    assert.equal((await views.getBalanceView(userB)).totalMinutes, 999);
  });

  test("פרטי החזקה: זמן פקיעה מהשרת, חלוקת תשלום, הרשאות, והמצב אחרי פקיעה ואחרי אישור", async () => {
    await seedPackage(userA, 30);
    const h = await hold(userA, "ROOM3", 10);

    const d = await views.getHoldDetails(h.id, userA);
    assert.equal(d.holdActive, true);
    assert.equal(d.holdExpiresAt, h.holdExpiresAt!.toISOString());
    assert.ok(Math.abs(Date.parse(d.serverNow) - Date.now()) < 5000);
    assert.deepEqual([d.fullPriceAgorot, d.availableBalanceMinutes, d.durationMinutes], [7500, 30, 60]);
    assert.deepEqual(d.plan, { packageMinutes: 30, cashAgorot: 3750, discountAgorot: 0, discountLabel: null, fullyCoveredByBalance: false });
    assert.equal(d.payment, null);

    await assert.rejects(() => views.getHoldDetails(h.id, userB), { code: "NOT_FOUND" });
    await assert.rejects(() => views.getHoldDetails("nope", userA), { code: "NOT_FOUND" });

    // אחרי פקיעה (לפי השרת): אין החזקה פעילה ואין תוכנית תשלום
    const expired = await views.getHoldDetails(h.id, userA, new Date(Date.now() + 11 * MIN));
    assert.deepEqual([expired.holdActive, expired.holdExpiresAt, expired.plan], [false, null, null]);

    // תשלום משולב שהסתיים באישור: החלוקה מוצגת מהשרת
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    const pending = await views.getHoldDetails(h.id, userA);
    assert.deepEqual([pending.payment?.status, pending.payment?.amountAgorot, pending.payment?.packageMinutes], ["PENDING", 3750, 30]);
    assert.equal(pending.payment?.providerPaymentId, started.providerPaymentId);
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider });
    const done = await views.getHoldDetails(h.id, userA);
    assert.deepEqual([done.status, done.paidFromBalanceMinutes, done.paidCashAgorot, done.holdActive], ["CONFIRMED", 30, 3750, false]);
  });

  test("פרטי החזקה אחרי תשלום מאוחר: ההחזר מופיע ולא מוסתר", async () => {
    const h = await hold(userA, "ROOM3", 10);
    const started = await svc.startBookingPayment({ appointmentId: h.id, userId: userA, provider });
    await provider.completeCheckout(started.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: started.paymentId, provider, now: new Date(Date.now() + 11 * MIN) });
    const d = await views.getHoldDetails(h.id, userA);
    assert.equal(d.status, "CANCELLED");
    assert.deepEqual([d.payment?.status, d.payment?.refundedAgorot], ["SUCCEEDED", 7500]);
  });

  test("היסטוריה: רכישות, תשלומים, ניצול, החזרת דקות, זיכויים והחזרים של המשתמש בלבד", async () => {
    await buy(userA, 5);
    await buy(userB, 10);
    const h = await hold(userA, "ROOM3", 10);
    await confirmFromBalance(userA, h.id);
    await svc.cancelBooking({
      appointmentId: h.id,
      requester: { id: userA, role: "CLIENT" },
      provider,
      now: new Date(h.startTime.getTime() - 48 * 3600_000),
    });
    // תשלום בכסף שהוחזר
    const h2 = await hold(userA, "ROOM4", 10);
    const s2 = await svc.startBookingPayment({ appointmentId: h2.id, userId: userA, provider, useBalance: false });
    await provider.completeCheckout(s2.providerPaymentId, "success");
    await svc.finalizeBookingPayment({ paymentId: s2.paymentId, provider, now: new Date(Date.now() + 11 * MIN) });
    await seedCredit(userA, 60, new Date(Date.now() + 25 * DAY));

    const entries = await views.getPaymentHistory(userA);
    const kinds = new Set(entries.map((e) => e.kind));
    for (const k of ["PACKAGE_PURCHASE", "BOOKING_PAYMENT", "MINUTES_USED", "MINUTES_RESTORED", "CREDIT_GRANTED", "REFUND"]) {
      assert.ok(kinds.has(k as never), `חסר ${k}`);
    }
    const purchase = entries.find((e) => e.kind === "PACKAGE_PURCHASE")!;
    assert.deepEqual([purchase.hours, purchase.amountAgorot, purchase.status], [5, 30000, "SUCCEEDED"]);
    assert.equal(entries.find((e) => e.kind === "REFUND")?.amountAgorot, 7500);
    assert.equal(entries.find((e) => e.kind === "MINUTES_USED")?.minutes, 60);
    assert.ok(entries.every((e, i) => i === 0 || entries[i - 1].at >= e.at), "ממוין מהחדש לישן");

    // בידוד: משתמש אחר רואה רק את שלו
    const forB = await views.getPaymentHistory(userB);
    assert.ok(forB.every((e) => e.kind === "PACKAGE_PURCHASE" && e.hours === 10));
    assert.equal(forB.length, 1);
    assert.equal((await views.getPaymentHistory(pendingUser)).length, 0);
  });

  test("התאוששות בשרת (runPaymentRecovery): לקוח ששילם וסגר את האתר, בלי התראה - החבילה מופעלת פעם אחת בלבד", async () => {
    const recovery = await import("@/lib/payments/recovery");
    const before = await prisma.hoursPackage.count({ where: { userId: userA } });
    const paid = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const abandoned = await pkgs.startPackagePurchase({ userId: userB, hours: 10, clientKey: nextKey(), provider });
    await provider.completeCheckout(paid.providerPaymentId!, "success");
    // הלקוח סגר את האתר: אין התראה ואין בדיקה מהדפדפן. התשלומים בני חצי שעה (בתוך חלון ההתאוששות)
    const old = new Date(Date.now() - 30 * 60_000);
    await prisma.payment.updateMany({ where: { id: { in: [paid.paymentId, abandoned.paymentId] } }, data: { createdAt: old } });

    const first = await recovery.runPaymentRecovery({ provider });
    assert.equal(first.outcomes.PACKAGE_ACTIVATED, 1);
    assert.equal((await payOf(paid.paymentId)).status, "SUCCEEDED");
    assert.equal((await payOf(abandoned.paymentId)).status, "PENDING");
    const pkg = await prisma.hoursPackage.findUniqueOrThrow({ where: { paymentId: paid.paymentId } });
    assert.equal(pkg.minutesTotal, 300);

    // ריצה חוזרת מיד: התשלום שהופעל כבר לא ממתין, והנטוש בהשהיה - אין זיכוי נוסף ואין פנייה לספק
    const second = await recovery.runPaymentRecovery({ provider });
    assert.equal(second.checked, 0);
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), before + 1);

    // מעל 48 שעות: "זנב ארוך" - נבדק לכל היותר פעם ביום (כאן נבדק לפני 7 שעות, ולכן בהשהיה ולא פונים לספק)
    await prisma.payment.update({ where: { id: abandoned.paymentId }, data: { createdAt: new Date(Date.now() - 49 * 60 * 60_000) } });
    const third = await recovery.runPaymentRecovery({ provider, now: new Date(Date.now() + 7 * 60 * 60_000) });
    assert.equal(third.scanned, 1);
    assert.equal(third.checked, 0);
    // מעל 90 יום: לא נסרק כלל
    await prisma.payment.update({ where: { id: abandoned.paymentId }, data: { createdAt: new Date(Date.now() - 91 * DAY) } });
    assert.equal((await recovery.runPaymentRecovery({ provider })).scanned, 0);
  });

  // ───────────── רכישה פתוחה אחת, התחלה מחדש, קישורים שהוחלפו והתאוששות (דצמבר 2026) ─────────────

  const trialUser = (tag: string) =>
    prisma.user.create({
      data: { name: `pkg ${tag}`, email: `pkg-${tag}-${Date.now()}-${keyCounter++}@test.local`, passwordHash: "x", gender: "MALE", status: "APPROVED", adultDeclaredAt: new Date("2020-01-01") },
    });
  const opsKeys = async (kind: string, paymentId: string) => {
    const rows = await prisma.mockProviderRecord.findMany({ where: { key: { contains: `${kind}:${paymentId}` } } });
    return rows.map((r) => r.key.split(":")[1]).sort();
  };
  /** ספק שסטטוס התשלום שלו נקבע ידנית לכל מזהה (אחרת כמו ה-Mock), וסופר יצירות קישור */
  function controllable(base: InstanceType<typeof MockPaymentProvider>) {
    const status = new Map<string, "PENDING" | "SUCCEEDED" | "THROW">();
    const counters = { create: 0 };
    const p = new Proxy(base, {
      get(target, key) {
        if (key === "getPaymentStatus") {
          return async (id: string) => {
            const s = status.get(id);
            if (s === "THROW") throw new PaymentError("תקשורת עם Make נכשלה (בדיקה)");
            if (s === "SUCCEEDED") {
              const pay = await prisma.payment.findFirstOrThrow({ where: { providerPaymentId: id } });
              return { providerPaymentId: id, refundedAgorot: 0, status: "SUCCEEDED" as const, amountAgorot: pay.amountAgorot, paidTransactions: [{ transactionId: `TX-${id}`, amountAgorot: pay.amountAgorot }] };
            }
            if (s === "PENDING") {
              const pay = await prisma.payment.findFirstOrThrow({ where: { providerPaymentId: id } });
              return { providerPaymentId: id, refundedAgorot: 0, status: "PENDING" as const, amountAgorot: pay.amountAgorot };
            }
            return target.getPaymentStatus(id);
          };
        }
        if (key === "createPaymentRequest") {
          return async (input: Parameters<typeof target.createPaymentRequest>[0]) => {
            counters.create++;
            return target.createPaymentRequest(input);
          };
        }
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as PaymentProvider;
    return { p, status, counters };
  }

  test("רכישה פתוחה אחת: 8 בקשות מקבילות עם מפתחות שונים - עסקה אחת, אותו קישור, ובלי יצירת קישור נוסף", async () => {
    const c = controllable(provider);
    const starts = await Promise.all(Array.from({ length: 8 }, () => pkgs.startPackagePurchase({ userId: userB, hours: 5, clientKey: nextKey(), provider: c.p })));
    assert.equal(new Set(starts.map((s) => s.paymentId)).size, 1);
    assert.equal(new Set(starts.map((s) => s.providerPaymentId)).size, 1);
    assert.equal(new Set(starts.map((s) => s.checkoutUrl)).size, 1);
    assert.equal(starts.filter((s) => s.resumed).length, 7);
    assert.equal(await prisma.payment.count({ where: { userId: userB } }), 1);
    // תשלום אחד = כרטיסייה אחת
    await provider.completeCheckout(starts[0].providerPaymentId!, "success");
    await Promise.all(starts.map((s) => pkgs.finalizePackagePayment({ paymentId: s.paymentId, provider })));
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userB } }), 1);
  });

  test("רכישה משני מכשירים: המכשיר השני מקבל את אותה רכישה ואותו קישור, והרכישה הפתוחה מוצגת לפי השרת", async () => {
    const deviceA = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const open = await pkgs.getOpenPackagePurchase(userA, provider);
    assert.equal(open?.paymentId, deviceA.paymentId);
    const deviceB = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    assert.equal(deviceB.paymentId, deviceA.paymentId);
    assert.equal(deviceB.checkoutUrl, deviceA.checkoutUrl);
    assert.equal(deviceB.resumed, true);
    // כרטיסייה אחרת בזמן שיש רכישה פתוחה: חסימה מפורשת, בלי עסקה חדשה
    await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider }), { code: "PURCHASE_OPEN" });
    assert.equal(await prisma.payment.count({ where: { userId: userA } }), 1);
    // משתמש אחר אינו רואה אותה
    assert.equal(await pkgs.getOpenPackagePurchase(userB, provider), null);
  });

  test("יציאה מעמוד Grow וחזרה: 'רכישה' שוב ממשיכה את אותה רכישה; רכישה שנכשלה אינה חוסמת רכישה חדשה", async () => {
    const first = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: first.paymentId, provider })).outcome, "PENDING");
    const again = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    assert.equal(again.paymentId, first.paymentId);
    await provider.completeCheckout(first.providerPaymentId!, "failure");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: first.paymentId, provider })).outcome, "PAYMENT_FAILED");
    const fresh = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    assert.notEqual(fresh.paymentId, first.paymentId);
  });

  test("כשל/timeout ביצירת קישור דרך Make: אין קישור נוסף ואין עסקה נוספת; מצב לא ידוע חוסם התחלה מחדש ומתריע פעם אחת", async () => {
    let unknown = false;
    const failing = new Proxy(provider, {
      get(target, key) {
        if (key === "createPaymentRequest") {
          return async () => {
            unknown = true;
            throw new PaymentError("תקשורת עם Make נכשלה או חרגה מהזמן - מצב הקישור לא ידוע");
          };
        }
        if (key === "getCreateRequestState") return async () => (unknown ? "unknown" : "none");
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as PaymentProvider;
    await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: failing }));
    const pay = await prisma.payment.findFirstOrThrow({ where: { userId: userA } });
    // ניסיון נוסף (מפתח אחר/מכשיר אחר): אותה רכישה, ולא נשלחת בקשה נוספת ל-Make
    for (let i = 0; i < 2; i++) {
      await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: failing }), { code: "LINK_UNKNOWN" });
    }
    await assert.rejects(() => pkgs.restartPackagePurchase({ userId: userA, paymentId: pay.id, provider: failing }), { code: "LINK_UNKNOWN" });
    assert.equal(await prisma.payment.count({ where: { userId: userA } }), 1);
    assert.equal((await payOf(pay.id)).status, "PENDING");
    // התראה אחת בלבד (אין SMTP בבדיקות: נשארת ממתינה לניסיון חוזר, לא נוצרת שוב)
    assert.deepEqual(await opsKeys("LINK_UNKNOWN", pay.id), ["pending", "try"]);
  });

  test("התחלה מחדש: רק אחרי אימות שלא שולם; כשל זמני באימות לא משנה דבר; רכישה שכבר שולמה מופעלת במקום להחליף", async () => {
    const c = controllable(provider);
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "THROW");
    await assert.rejects(() => pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p }));
    assert.equal((await payOf(a.paymentId)).status, "PENDING");

    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    const paid = await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p });
    assert.deepEqual(paid, { restarted: false, outcome: "PACKAGE_ACTIVATED" });
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: a.paymentId } }), 1);

    const b = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(b.providerPaymentId!, "PENDING");
    const r = await pkgs.restartPackagePurchase({ userId: userA, paymentId: b.paymentId, provider: c.p });
    assert.deepEqual(r, { restarted: true, outcome: "PAYMENT_CANCELLED" });
    const bRow = await payOf(b.paymentId);
    assert.equal(bRow.status, "CANCELLED");
    assert.equal(bRow.failureCode, "superseded_by_customer");
    // עכשיו אפשר לפתוח רכישה חדשה (קישור חדש)
    const created = c.counters.create;
    const n = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.notEqual(n.paymentId, b.paymentId);
    assert.notEqual(n.providerPaymentId, b.providerPaymentId);
    assert.equal(c.counters.create, created + 1);
    // לקוח אחר לא יכול להתחיל מחדש רכישה שאינה שלו
    await assert.rejects(() => pkgs.restartPackagePurchase({ userId: userB, paymentId: n.paymentId, provider: c.p }), { code: "NOT_FOUND" });
  });

  test("תשלום בקישור שהוחלף: הכרטיסייה מופעלת אוטומטית, פעם אחת, עם התראה אחת למנהל; תשלום בשני הקישורים = שתי כרטיסיות", async () => {
    const c = controllable(provider);
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p });
    const b = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });

    // הלקוח משלם בקישור הישן: התראה מ-Grow (כמה משלוחים, במקביל)
    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    c.status.set(b.providerPaymentId!, "PENDING");
    const results = await Promise.all(Array.from({ length: 3 }, () => pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider: c.p, recheck: true })));
    assert.equal(results.filter((r) => r.outcome === "PACKAGE_ACTIVATED").length, 1);
    assert.equal((await payOf(a.paymentId)).status, "SUCCEEDED");
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: a.paymentId } }), 1);
    assert.deepEqual(await opsKeys("SUPERSEDED_PAID", a.paymentId), ["pending", "try"]);
    assert.equal((await anomaliesOf(a.paymentId)).length, 0);
    // הרכישה הפתוחה האחרת אומתה כלא-שולמה וסומנה "הוחלפה" - כדי שהלקוח לא יתבקש לשלם שוב
    assert.equal((await payOf(b.paymentId)).failureCode, "superseded_after_paid");

    // ובכל זאת שילם גם בקישור השני: גם היא מופעלת (לפי ההחלטה העסקית), עם התראה, בלי החזר
    c.status.set(b.providerPaymentId!, "SUCCEEDED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: b.paymentId, provider: c.p, recheck: true })).outcome, "PACKAGE_ACTIVATED");
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), 2);
    assert.deepEqual(await opsKeys("SUPERSEDED_PAID", b.paymentId), ["pending", "try"]);
    assert.equal(await prisma.refund.count({}), 0);
  });

  test("ביטול מנהל (לא החלפה) ממשיך לעבור לטיפול ידני גם כשהתשלום מאומת", async () => {
    const c = controllable(provider);
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    await prisma.payment.update({ where: { id: a.paymentId }, data: { status: "CANCELLED", failureCode: "admin_cancelled" } });
    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider: c.p, recheck: true })).outcome, "PAYMENT_REVIEW");
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: a.paymentId } }), 0);
    assert.equal((await anomaliesOf(a.paymentId))[0].kind, "PAID_AFTER_CANCEL");
  });

  test("מספר תשלומים מרבי נקבע לפי הסכום הסופי אחרי הנחה, ונשלח לספק", async () => {
    const seen: { amount: number; max: string | undefined }[] = [];
    const spy = new Proxy(provider, {
      get(target, key) {
        if (key === "createPaymentRequest") {
          return async (input: { amountAgorot: number; metadata?: Record<string, string> }) => {
            seen.push({ amount: input.amountAgorot, max: input.metadata?.maxPayments });
            return (target as never as { createPaymentRequest: (i: unknown) => Promise<unknown> }).createPaymentRequest(input);
          };
        }
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as typeof provider;
    const t = await trialUser("inst-trial");
    const discounted = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: spy });
    assert.ok(discounted.discountAgorot > 0);
    assert.equal(seen[0].amount, discounted.amountAgorot);
    assert.equal(seen[0].max, String(maxPaymentsForAmount(discounted.amountAgorot)), "לפי הסכום אחרי ההנחה");
    const u = await trialUser("inst-regular");
    await prisma.user.update({ where: { id: u.id }, data: { trialDiscountUsedAt: new Date("2020-01-01") } });
    const full = await pkgs.startPackagePurchase({ userId: u.id, hours: 20, clientKey: nextKey(), provider: spy });
    assert.equal(seen[1].amount, full.amountAgorot);
    assert.equal(seen[1].max, String(maxPaymentsForAmount(full.amountAgorot)));
  });

  test("הנחת התנסות: נשמרת על הרכישה הפתוחה; תשלום בשני קישורים עם הנחה - שתי כרטיסיות במחיר ששולם, התראה, ואין הנחה בעתיד", async () => {
    const c = controllable(provider);
    const t = await trialUser("trial-both");
    const a = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.ok(a.discountAgorot > 0);
    // לחיצה נוספת (מפתח אחר) ממשיכה את אותה רכישה עם אותה הנחה
    const same = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.equal(same.paymentId, a.paymentId);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: t.id } })).trialDiscountReservedPaymentId, a.paymentId);

    c.status.set(a.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: t.id, paymentId: a.paymentId, provider: c.p });
    const b = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.ok(b.discountAgorot > 0, "ההנחה עוברת לרכישה החדשה");
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: t.id } })).trialDiscountReservedPaymentId, b.paymentId);

    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    c.status.set(b.providerPaymentId!, "PENDING");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider: c.p, recheck: true })).outcome, "PACKAGE_ACTIVATED");
    c.status.set(b.providerPaymentId!, "SUCCEEDED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: b.paymentId, provider: c.p, recheck: true })).outcome, "PACKAGE_ACTIVATED");

    const cards = await prisma.hoursPackage.findMany({ where: { userId: t.id } });
    assert.equal(cards.length, 2);
    assert.ok(cards.every((k) => k.pricePaidAgorot === a.amountAgorot));
    assert.deepEqual(await opsKeys("SUPERSEDED_PAID_DOUBLE_TRIAL", b.paymentId), ["pending", "try"]);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: t.id } });
    assert.ok(u.trialDiscountUsedAt);
    assert.equal(u.trialDiscountReservedPaymentId, null);
    // החריג אינו מקנה הנחה נוספת: רכישה חדשה במחיר מלא
    const later = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.equal(later.discountAgorot, 0);
  });

  test("Webhook במקביל להתחלה מחדש: בכל סדר - כרטיסייה אחת, אין חריגה, ואין רכישה תקועה", async () => {
    for (let round = 0; round < 4; round++) {
      await wipe();
      const c = controllable(newProvider());
      const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
      // האימות של ההתחלה מחדש רואה "לא שולם", ומיד אחריו מגיע תשלום + התראה
      let calls = 0;
      const racing = new Proxy(c.p, {
        get(target, key) {
          if (key === "getPaymentStatus") {
            return async (id: string) => {
              calls++;
              c.status.set(id, calls === 1 ? "PENDING" : "SUCCEEDED");
              return target.getPaymentStatus(id);
            };
          }
          const v = Reflect.get(target, key, target);
          return typeof v === "function" ? v.bind(target) : v;
        },
      }) as PaymentProvider;
      const [r] = await Promise.all([
        pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: racing }).catch((e) => e),
        pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider: racing, recheck: true }),
      ]);
      // התראה מאוחרת נוספת אחרי הכול
      await pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider: racing, recheck: true });
      assert.ok(!(r instanceof Error), String(r));
      assert.equal(await prisma.hoursPackage.count({ where: { paymentId: a.paymentId } }), 1, `round ${round}`);
      assert.equal((await payOf(a.paymentId)).status, "SUCCEEDED");
      assert.equal((await anomaliesOf(a.paymentId)).length, 0);
    }
  });

  test("התחלה מחדש אינה ננעלת הדדית מול הפעלת התשלום (נעילת התשלום ואז שורת הלקוח)", async () => {
    await wipe();
    const c = controllable(newProvider());
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "PENDING");
    let restarting: Promise<unknown> | undefined;
    // כמו ההפעלה מה-Webhook: נועלת את התשלום, ואז יצירת הכרטיסייה נועלת (FOR KEY SHARE) את שורת הלקוח
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${a.paymentId} FOR UPDATE`;
        restarting = pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p }).catch((e) => e);
        // ממתינים עד שההתחלה מחדש נחסמת על שורת התשלום
        for (let i = 0; ; i++) {
          const [{ n }] = await prisma.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          if (n > 0) break;
          assert.ok(i < 200, "ההתחלה מחדש לא הגיעה לנעילה");
          await new Promise((r) => setTimeout(r, 25));
        }
        await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userA} FOR KEY SHARE`;
      },
      { timeout: 20_000 },
    );
    const r = await restarting;
    assert.ok(!(r instanceof Error), String(r));
    assert.equal((await payOf(a.paymentId)).status, "CANCELLED");
  });

  test("תשלום בלי Webhook, גם בקישור שהוחלף וגם בקישור בן 10 ימים: ההתאוששות מפעילה פעם אחת; מעבר ל-90 יום לא נסרק", async () => {
    const recovery = await import("@/lib/payments/recovery");
    const c = controllable(provider);
    // קישור שהוחלף, שולם אחרי 5 ימים
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p });
    // רכישה פתוחה של לקוח אחר, בת 10 ימים, שולמה
    const b = await pkgs.startPackagePurchase({ userId: userB, hours: 5, clientKey: nextKey(), provider: c.p });
    await prisma.payment.update({ where: { id: a.paymentId }, data: { createdAt: new Date(Date.now() - 5 * DAY) } });
    await prisma.payment.update({ where: { id: b.paymentId }, data: { createdAt: new Date(Date.now() - 10 * DAY) } });
    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    c.status.set(b.providerPaymentId!, "SUCCEEDED");

    const run1 = await recovery.runPaymentRecovery({ provider: c.p });
    assert.equal(run1.outcomes.PACKAGE_ACTIVATED, 2);
    const run2 = await recovery.runPaymentRecovery({ provider: c.p });
    assert.equal(run2.checked, 0);
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: { in: [a.paymentId, b.paymentId] } } }), 2);

    // רכישה בת 100 יום אינה נסרקת אוטומטית
    const old = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    await prisma.payment.update({ where: { id: old.paymentId }, data: { createdAt: new Date(Date.now() - 100 * DAY) } });
    const run3 = await recovery.runPaymentRecovery({ provider: c.p, now: new Date(Date.now() + 8 * DAY) });
    assert.equal(run3.outcomes.PACKAGE_ACTIVATED ?? 0, 0);
  });

  test("הרצה ידנית של מנגנון ההתאוששות כמו נתיב ה-Cron: הרצה מקבילה נחסמת, זיכוי חד-פעמי, והתראות שלא נשלחו מנוסות שוב פעם אחת", async () => {
    const recovery = await import("@/lib/payments/recovery");
    const { handleStalePendingPayments } = await import("@/lib/payments/stale-pending");
    const { retryPendingOpsAlerts } = await import("@/lib/payments/ops-alerts");
    const { acquireCronRun, finishCronRun } = await import("@/lib/cron-lock");
    await prisma.cronRun.deleteMany({ where: { job: "payment-recovery-test" } });
    const c = controllable(provider);
    // קישור שהוחלף ושולם בלי Webhook, ורכישה נטושה
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p });
    const abandoned = await pkgs.startPackagePurchase({ userId: userB, hours: 5, clientKey: nextKey(), provider: c.p });
    await prisma.payment.updateMany({ where: { id: { in: [a.paymentId, abandoned.paymentId] } }, data: { createdAt: new Date(Date.now() - 30 * 60_000) } });
    c.status.set(a.providerPaymentId!, "SUCCEEDED");

    const now = new Date();
    const runs = await Promise.all([1, 2].map(() => acquireCronRun(prisma, { job: "payment-recovery-test", period: "2026-12", trigger: "cron", now })));
    assert.equal(runs.filter(Boolean).length, 1, "רק ריצה אחת בכל רגע");
    const run = runs.find(Boolean)!;
    const summary = await recovery.runPaymentRecovery({ provider: c.p, now });
    const stale = await handleStalePendingPayments({ provider: c.p, now });
    const sent: string[] = [];
    const alertsRetried = await retryPendingOpsAlerts({ now: new Date(now.getTime() + 11 * 60_000), send: async (x) => void sent.push(x.subject) });
    await finishCronRun(prisma, run.id, "SUCCEEDED", { ...summary, stale, alertsRetried });

    assert.equal(summary.outcomes.PACKAGE_ACTIVATED, 1);
    assert.equal((await payOf(a.paymentId)).status, "SUCCEEDED");
    assert.equal((await payOf(abandoned.paymentId)).status, "PENDING");
    // ההתראה על הקישור שהוחלף נוצרה בהפעלה (אין SMTP), ונשלחה פעם אחת בניסיון החוזר
    assert.equal(alertsRetried, 1);
    assert.equal(sent.length, 1);
    assert.equal(await retryPendingOpsAlerts({ now: new Date(now.getTime() + 60 * 60_000), send: async (x) => void sent.push(x.subject) }), 0);
    // ריצה חוזרת: אין זיכוי נוסף ואין פנייה לספק (השהיה)
    const again = await recovery.runPaymentRecovery({ provider: c.p });
    assert.equal(again.checked, 0);
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: a.paymentId } }), 1);
    await prisma.cronRun.deleteMany({ where: { job: "payment-recovery-test" } });
  });

  test("בדיקה 4: תשלום שנדחה - אין זיכוי; דחייה (קוד 9) משאירה ממתין, כישלון מפורש = PAYMENT_FAILED", async () => {
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const declined = scripted(provider, new Map([[started.providerPaymentId!, { status: "PENDING" as const, amountAgorot: 30000 }]]));
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: declined })).outcome, "PENDING");
    await provider.completeCheckout(started.providerPaymentId!, "failure");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider })).outcome, "PAYMENT_FAILED");
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), 0);
    assert.equal(await remaining(userA), 0);
  });

  test("אישור לספק (approveTransaction) רק אחרי אימות וטיפול מוצלחים: לא בתשלום ממתין, לא בכשל אימות, כן אחרי הפעלה", async () => {
    const acks: string[] = [];
    let failVerify = false;
    const acking = new Proxy(provider, {
      get(target, key) {
        if (key === "parseWebhook") {
          return async (input: Parameters<PaymentProvider["parseWebhook"]>[0]) => {
            const ev = await target.parseWebhook(input);
            return { ...ev, acknowledge: async () => void acks.push(ev.eventId) };
          };
        }
        if (key === "getPaymentStatus" && failVerify) return async () => { throw new Error("verify down"); };
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as PaymentProvider;
    const started = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const hook = (id: string) => provider.buildWebhook({ eventId: id, type: "payment.updated", providerPaymentId: started.providerPaymentId! });

    // לפני תשלום: ממתין, בלי אישור
    assert.equal((await svc.handlePaymentWebhook({ provider: acking, ...hook("ack_pending") })).finalize?.outcome, "PENDING");
    assert.deepEqual(acks, []);
    await provider.completeCheckout(started.providerPaymentId!, "success");
    // אימות נכשל: שגיאה, בלי אישור, בלי זיכוי. האירוע נשאר לא-מעובד
    failVerify = true;
    await assert.rejects(() => svc.handlePaymentWebhook({ provider: acking, ...hook("ack_fail") }));
    assert.deepEqual(acks, []);
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: started.paymentId } }), 0);
    // ניסיון חוזר של אותה התראה אחרי שהאימות חזר: זיכוי ואז אישור
    failVerify = false;
    assert.equal((await svc.handlePaymentWebhook({ provider: acking, ...hook("ack_fail") })).finalize?.outcome, "PACKAGE_ACTIVATED");
    assert.deepEqual(acks, ["ack_fail"]);
    // התראה חוזרת: כבר זוכה, מאשרים שוב (מניעת כפילות האישור עצמו היא בספק), בלי זיכוי כפול
    assert.equal((await svc.handlePaymentWebhook({ provider: acking, ...hook("ack_again") })).finalize?.outcome, "ALREADY_ACTIVATED");
    assert.deepEqual(acks, ["ack_fail", "ack_again"]);
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: started.paymentId } }), 1);
    // אירוע שכבר עובד: DUPLICATE, בלי אישור נוסף
    assert.equal((await svc.handlePaymentWebhook({ provider: acking, ...hook("ack_again") })).outcome, "DUPLICATE");
    assert.equal(acks.length, 2);
  });

  test("isWebhookHandled: רק תוצאות שהושלמו מאושרות לספק", () => {
    for (const o of ["PACKAGE_ACTIVATED", "ALREADY_ACTIVATED", "PAYMENT_REVIEW", "CONFIRMED", "ALREADY_CONFIRMED"]) assert.equal(svc.isWebhookHandled(o), true, o);
    for (const o of ["PENDING", "PAYMENT_FAILED", "PAYMENT_CANCELLED", "AMOUNT_MISMATCH"]) assert.equal(svc.isWebhookHandled(o), false, o);
  });

  test("בדיקה 8: Webhook מאוחר - אחרי הפעלה מהדפדפן, לפני שהספק עודכן, ואחרי ההתאוששות - בלי זיכוי כפול ובלי אובדן", async () => {
    const recovery = await import("@/lib/payments/recovery");
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    await provider.completeCheckout(a.providerPaymentId!, "success");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider })).outcome, "PACKAGE_ACTIVATED");
    for (const id of ["late1", "late2"]) {
      const w = provider.buildWebhook({ eventId: `evt_${id}`, type: "payment.updated", providerPaymentId: a.providerPaymentId! });
      await svc.handlePaymentWebhook({ provider, ...w });
    }
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: a.paymentId } }), 1);

    const b = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider });
    const early = provider.buildWebhook({ eventId: "evt_early", type: "payment.updated", providerPaymentId: b.providerPaymentId! });
    await svc.handlePaymentWebhook({ provider, ...early });
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: b.paymentId } }), 0);
    await provider.completeCheckout(b.providerPaymentId!, "success");
    await prisma.payment.update({ where: { id: b.paymentId }, data: { createdAt: new Date(Date.now() - 30 * 60_000) } });
    const run = await recovery.runPaymentRecovery({ provider });
    assert.equal(run.outcomes.PACKAGE_ACTIVATED, 1);
    const lateB = provider.buildWebhook({ eventId: "evt_late_b", type: "payment.updated", providerPaymentId: b.providerPaymentId! });
    await svc.handlePaymentWebhook({ provider, ...lateB });
    assert.equal(await prisma.hoursPackage.count({ where: { paymentId: b.paymentId } }), 1);
    assert.equal(await remaining(userA), 600);
  });

  // ───────────── שלוש כרטיסיות (5/10/20 שעות) באותה תשתית רכישה, תחת היקף התשלום המקוון האמיתי ─────────────

  /** ספק נשלט שמזדהה כספק אמיתי ("make"), כך שהיקף התשלום המקוון (online-scope) נאכף עליו כמו ב-Staging */
  function scopedControllable() {
    const c = controllable(newProvider());
    const p = new Proxy(c.p, {
      get(target, key) {
        if (key === "name") return "make";
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as PaymentProvider;
    return { ...c, p };
  }
  const priceOf = (hours: number) => HOURS_PACKAGES.find((x) => x.hours === hours)!.priceAgorot;
  const cardOf = (paymentId: string) => prisma.hoursPackage.findUniqueOrThrow({ where: { paymentId } });

  test("שלוש הכרטיסיות: עסקה במחיר מטבלת המחירים, הפעלה במספר השעות הנכון, תוקף שנה, ורכישה נוספת אחרי סיום קודמת", async () => {
    const c = scopedControllable();
    for (const hours of [5, 10, 20]) {
      const started = await pkgs.startPackagePurchase({ userId: userA, hours, clientKey: nextKey(), provider: c.p });
      assert.equal(started.hours, hours);
      assert.equal(started.amountAgorot, priceOf(hours), `מחיר ${hours}`);
      assert.equal(started.discountAgorot, 0);
      assert.ok(started.checkoutUrl, "נוצר קישור תשלום");
      const row = await payOf(started.paymentId);
      assert.equal(row.packageHours, hours);
      assert.equal(row.provider, "make");
      // לפני תשלום: אין כרטיסייה
      c.status.set(started.providerPaymentId!, "PENDING");
      assert.equal((await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: c.p })).outcome, "PENDING");
      c.status.set(started.providerPaymentId!, "SUCCEEDED");
      const now = new Date();
      // חזרה מ-Grow + Webhook + בדיקה חוזרת: הפעלה אחת בלבד
      const results = await Promise.all([1, 2, 3].map((i) => pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider: c.p, now, recheck: i > 1 })));
      assert.equal(results.filter((r) => r.outcome === "PACKAGE_ACTIVATED").length, 1);
      const card = await cardOf(started.paymentId);
      assert.equal(card.hours, hours);
      assert.equal(card.minutesTotal, hours * 60);
      assert.equal(card.minutesRemaining, hours * 60);
      assert.equal(card.pricePaidAgorot, priceOf(hours));
      assert.equal(card.workshop, false);
      const days = (card.expiresAt.getTime() - card.purchasedAt.getTime()) / DAY;
      assert.ok(days >= 364 && days <= 366, `תוקף שנה (${days})`);
    }
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), 3);
    assert.equal(await remaining(userA), (5 + 10 + 20) * 60);
    assert.equal(await prisma.paymentAnomaly.count({}), 0);
  });

  test("היקף מקוון: רק 5/10/20 רגילות. סדנאות, מספר שעות אחר וכרטיסיות שהוסרו נדחים בלי עסקה ובלי פנייה לספק", async () => {
    const c = scopedControllable();
    const cases: [number, boolean][] = [[5, true], [10, true], [20, true], [7, false], [50, false], [100, false], [0, false], [-5, false]];
    for (const [hours, workshop] of cases) {
      await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours, workshop, clientKey: nextKey(), provider: c.p }), { code: "INVALID" }, `${hours}/${workshop}`);
    }
    assert.equal(await prisma.payment.count({ where: { userId: userA } }), 0);
    assert.equal(c.counters.create, 0);
  });

  test("המחיר נקבע בשרת: שינוי מחיר בטבלה חל על עסקה חדשה בלבד; עסקה שנוצרה ממשיכה ומופעלת במחיר שנקבע לה", async () => {
    const c = scopedControllable();
    try {
      const old = await pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider: c.p });
      assert.equal(old.amountAgorot, 55000);
      await setCardPrice(10, 60000);
      // אותה רכישה פתוחה (המשך בקישור הקיים): אותו מחיר ואותו קישור
      const resumed = await pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider: c.p });
      assert.equal(resumed.paymentId, old.paymentId);
      assert.equal(resumed.amountAgorot, 55000);
      assert.equal(resumed.checkoutUrl, old.checkoutUrl);
      c.status.set(old.providerPaymentId!, "SUCCEEDED");
      assert.equal((await pkgs.finalizePackagePayment({ paymentId: old.paymentId, provider: c.p })).outcome, "PACKAGE_ACTIVATED");
      assert.equal((await cardOf(old.paymentId)).pricePaidAgorot, 55000);
      // עסקה חדשה: המחיר החדש מהטבלה
      const fresh = await pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider: c.p });
      assert.equal(fresh.amountAgorot, 60000);
    } finally {
      await setCardPrice(10, 55000);
    }
  });

  test("תשלום בסכום שאינו של העסקה (למשל סכום של 5 שעות בקישור של 20) אינו מפעיל כרטיסייה; מפתח בקשה של 5 לא הופך ל-20", async () => {
    const c = scopedControllable();
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: nextKey(), provider: c.p });
    const wrong = new Proxy(c.p, {
      get(target, key) {
        if (key === "getPaymentStatus") {
          return async (id: string) => ({ providerPaymentId: id, refundedAgorot: 0, status: "SUCCEEDED" as const, amountAgorot: 30000, paidTransactions: [{ transactionId: "TX-w", amountAgorot: 30000 }] });
        }
        const v = Reflect.get(target, key, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as PaymentProvider;
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider: wrong })).outcome, "AMOUNT_MISMATCH");
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), 0);

    c.status.set(a.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p });
    const key = nextKey();
    await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: key, provider: c.p });
    await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: key, provider: c.p }), { code: "CONFLICT" });
  });

  test("מעבר בין כרטיסיות: רכישה פתוחה של 5 חוסמת 10/20 עד התחלה מחדש; ההחלפה רק אחרי אימות שלא שולם; הכרטיסייה החדשה במחיר שלה", async () => {
    const c = scopedControllable();
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    for (const hours of [10, 20]) {
      await assert.rejects(() => pkgs.startPackagePurchase({ userId: userA, hours, clientKey: nextKey(), provider: c.p }), { code: "PURCHASE_OPEN" });
    }
    // אימות לא זמין: לא מחליפים
    c.status.set(a.providerPaymentId!, "THROW");
    await assert.rejects(() => pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p }));
    assert.equal((await payOf(a.paymentId)).status, "PENDING");
    // לקוח אחר אינו יכול להחליף רכישה שאינה שלו
    await assert.rejects(() => pkgs.restartPackagePurchase({ userId: userB, paymentId: a.paymentId, provider: c.p }), { code: "NOT_FOUND" });
    // אומת שלא שולם: מוחלפת, ואפשר לפתוח 20 שעות בקישור חדש ובמחיר של 20
    c.status.set(a.providerPaymentId!, "PENDING");
    assert.deepEqual(await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p }), { restarted: true, outcome: "PAYMENT_CANCELLED" });
    const created = c.counters.create;
    const b = await pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: nextKey(), provider: c.p });
    assert.equal(c.counters.create, created + 1);
    assert.notEqual(b.providerPaymentId, a.providerPaymentId);
    assert.equal(b.amountAgorot, priceOf(20));
    assert.equal((await payOf(a.paymentId)).failureCode, "superseded_by_customer");
    // ועכשיו מ-20 ל-10
    c.status.set(b.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: userA, paymentId: b.paymentId, provider: c.p });
    const d = await pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider: c.p });
    assert.equal(d.amountAgorot, priceOf(10));
    c.status.set(d.providerPaymentId!, "SUCCEEDED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: d.paymentId, provider: c.p })).outcome, "PACKAGE_ACTIVATED");
    assert.equal((await cardOf(d.paymentId)).hours, 10);
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA } }), 1);
  });

  test("התחלה מחדש כשהקישור הקודם כבר שולם: הכרטיסייה הקודמת (10) מופעלת ולא נפתחת רכישה חדשה; אחר כך אפשר לרכוש 20", async () => {
    const c = scopedControllable();
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    assert.deepEqual(await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p }), { restarted: false, outcome: "PACKAGE_ACTIVATED" });
    assert.equal((await cardOf(a.paymentId)).hours, 10);
    const b = await pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: nextKey(), provider: c.p });
    assert.equal(b.amountAgorot, priceOf(20));
  });

  test("תשלום בקישור הישן אחרי החלפת סוג: 5 שעות במחיר ששולם (לא 20); הרכישה החדשה מסומנת; תשלום בשני הקישורים = שתי הכרטיסיות המקוריות", async () => {
    const c = scopedControllable();
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p });
    const b = await pkgs.startPackagePurchase({ userId: userA, hours: 20, clientKey: nextKey(), provider: c.p });

    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    c.status.set(b.providerPaymentId!, "PENDING");
    // Webhook של הקישור הישן (כמה משלוחים במקביל)
    const r = await Promise.all([1, 2].map(() => pkgs.finalizePackagePayment({ paymentId: a.paymentId, provider: c.p, recheck: true })));
    assert.equal(r.filter((x) => x.outcome === "PACKAGE_ACTIVATED").length, 1);
    const cardA = await cardOf(a.paymentId);
    assert.equal(cardA.hours, 5);
    assert.equal(cardA.minutesTotal, 300);
    assert.equal(cardA.pricePaidAgorot, priceOf(5));
    assert.equal(await prisma.hoursPackage.count({ where: { userId: userA, hours: 20 } }), 0, "אין 20 שעות על תשלום של 5");
    assert.deepEqual(await opsKeys("SUPERSEDED_PAID", a.paymentId), ["pending", "try"]);
    assert.equal((await payOf(b.paymentId)).failureCode, "superseded_after_paid");

    // ובכל זאת שילם גם על 20: מופעלת כרטיסיית 20 (על התשלום שלה), עם התראה
    c.status.set(b.providerPaymentId!, "SUCCEEDED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: b.paymentId, provider: c.p, recheck: true })).outcome, "PACKAGE_ACTIVATED");
    assert.equal((await cardOf(b.paymentId)).hours, 20);
    assert.equal(await remaining(userA), (5 + 20) * 60);
    assert.equal(await prisma.refund.count({}), 0);
  });

  test("התאוששות בלי Webhook: קישור 10 שהוחלף וקישור 20 פתוח ששולמו מופעלים פעם אחת כל אחד, במספר השעות של כל עסקה", async () => {
    const recovery = await import("@/lib/payments/recovery");
    const c = scopedControllable();
    const a = await pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider: c.p });
    c.status.set(a.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: userA, paymentId: a.paymentId, provider: c.p });
    const b = await pkgs.startPackagePurchase({ userId: userB, hours: 20, clientKey: nextKey(), provider: c.p });
    await prisma.payment.updateMany({ where: { id: { in: [a.paymentId, b.paymentId] } }, data: { createdAt: new Date(Date.now() - 2 * DAY) } });
    c.status.set(a.providerPaymentId!, "SUCCEEDED");
    c.status.set(b.providerPaymentId!, "SUCCEEDED");
    const run1 = await recovery.runPaymentRecovery({ provider: c.p });
    assert.equal(run1.outcomes.PACKAGE_ACTIVATED, 2);
    const run2 = await recovery.runPaymentRecovery({ provider: c.p });
    assert.equal(run2.checked, 0);
    assert.equal((await cardOf(a.paymentId)).hours, 10);
    assert.equal((await cardOf(b.paymentId)).hours, 20);
    assert.equal(await prisma.hoursPackage.count({}), 2);
  });

  test("הנחת התנסות: רק על כרטיסיית 5 הראשונה. 10/20 במחיר מלא; החלפה 5→20 משחררת את ההטבה, והחלפה 20→5 מחזירה אותה", async () => {
    const c = scopedControllable();
    const t = await trialUser("trial-3cards");
    for (const hours of [10, 20]) {
      const s = await pkgs.startPackagePurchase({ userId: t.id, hours, clientKey: nextKey(), provider: c.p });
      assert.equal(s.discountAgorot, 0, `אין הנחה על ${hours}`);
      assert.equal(s.amountAgorot, priceOf(hours));
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: t.id } })).trialDiscountReservedPaymentId, null);
      c.status.set(s.providerPaymentId!, "PENDING");
      await pkgs.restartPackagePurchase({ userId: t.id, paymentId: s.paymentId, provider: c.p });
    }
    // 5 שעות: עם הנחה, שמורה לרכישה
    const five = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.ok(five.discountAgorot > 0);
    assert.equal(five.amountAgorot, priceOf(5) - five.discountAgorot);
    // החלפה ל-20: ההטבה משתחררת ואינה עוברת ל-20
    c.status.set(five.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: t.id, paymentId: five.paymentId, provider: c.p });
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: t.id } })).trialDiscountReservedPaymentId, null);
    const twenty = await pkgs.startPackagePurchase({ userId: t.id, hours: 20, clientKey: nextKey(), provider: c.p });
    assert.equal(twenty.discountAgorot, 0);
    // החלפה חזרה ל-5: ההטבה זמינה שוב (טרם נוצלה)
    c.status.set(twenty.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: t.id, paymentId: twenty.paymentId, provider: c.p });
    const fiveAgain = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.ok(fiveAgain.discountAgorot > 0);
    c.status.set(fiveAgain.providerPaymentId!, "SUCCEEDED");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: fiveAgain.paymentId, provider: c.p })).outcome, "PACKAGE_ACTIVATED");
    assert.equal((await cardOf(fiveAgain.paymentId)).pricePaidAgorot, fiveAgain.amountAgorot);
    assert.ok((await prisma.user.findUniqueOrThrow({ where: { id: t.id } })).trialDiscountUsedAt);
    // אחרי ניצול: גם 5 במחיר מלא
    const later = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    assert.equal(later.discountAgorot, 0);
  });

  test("תשלום מאוחר בקישור 5 עם הנחה שהוחלף ל-10: נפתחת כרטיסיית 5 במחיר המוזל ששולם, וההטבה מסומנת כמנוצלת", async () => {
    const c = scopedControllable();
    const t = await trialUser("trial-switch-paid");
    const five = await pkgs.startPackagePurchase({ userId: t.id, hours: 5, clientKey: nextKey(), provider: c.p });
    c.status.set(five.providerPaymentId!, "PENDING");
    await pkgs.restartPackagePurchase({ userId: t.id, paymentId: five.paymentId, provider: c.p });
    const ten = await pkgs.startPackagePurchase({ userId: t.id, hours: 10, clientKey: nextKey(), provider: c.p });
    assert.equal(ten.discountAgorot, 0);
    c.status.set(five.providerPaymentId!, "SUCCEEDED");
    c.status.set(ten.providerPaymentId!, "PENDING");
    assert.equal((await pkgs.finalizePackagePayment({ paymentId: five.paymentId, provider: c.p, recheck: true })).outcome, "PACKAGE_ACTIVATED");
    const card = await cardOf(five.paymentId);
    assert.equal(card.hours, 5);
    assert.equal(card.pricePaidAgorot, five.amountAgorot);
    assert.ok((await prisma.user.findUniqueOrThrow({ where: { id: t.id } })).trialDiscountUsedAt);
    assert.equal((await payOf(ten.paymentId)).failureCode, "superseded_after_paid");
  });

  // ───────────── קטלוג הכרטיסיות (ניהול) ─────────────

  test("קטלוג: המיגרציה יוצרת את 5/10/20 (רגילות וסדנאות), והנחת ההיכרות רק לכרטיסיית 5 השעות הרגילה", async () => {
    const cards = await (await import("@/lib/payments/catalog-db")).listCatalog();
    assert.deepEqual(cards.filter((c) => !c.workshop).map((c) => c.hours), [5, 10, 20]);
    assert.deepEqual(cards.filter((c) => c.workshop).map((c) => c.hours), [5, 10, 20]);
    const intro = await prisma.promotion.findUniqueOrThrow({ where: { id: "intro-25" } });
    assert.deepEqual(intro.cardIds, ["regular-5"]);
    assert.deepEqual([intro.discountType, intro.discountValue, intro.appliesToBooking, intro.usageLimit, intro.active, intro.published], ["PERCENT", 25, true, "INTRO", true, true]);
  });

  test("קטלוג: הוספה, שינוי והשבתה חלים על רכישות חדשות בלבד; רכישה שבתהליך וכרטיסייה שנרכשה אינן משתנות", async () => {
    const catalog = await import("@/lib/payments/catalog-db");
    const original = await catalog.listCatalog();
    const save = (cards: typeof original | (Omit<(typeof original)[number], "id"> & { id?: string })[]) => catalog.saveCatalog({ adminId, cards });
    try {
      const added = await save([...original, { name: "7 שעות", hours: 7, priceAgorot: 42000, workshop: false, active: true }]);
      const seven = added.find((c) => c.hours === 7)!;
      const key = nextKey();
      const started = await pkgs.startPackagePurchase({ userId: userA, hours: 7, clientKey: key, provider });
      assert.equal(started.amountAgorot, 42000);

      // השבתה (שורה שלא נשלחה = מושבתת) ושינוי מחיר
      await save(added.filter((c) => c.id !== seven.id));
      assert.equal((await catalog.listCatalog()).find((c) => c.id === seven.id)!.active, false);
      await assert.rejects(() => pkgs.startPackagePurchase({ userId: userB, hours: 7, clientKey: nextKey(), provider }), { code: "INVALID" });

      // הרכישה שכבר נפתחה: אפשר להמשיך אותה, לשלם ולהפעיל במחיר ובשעות שננעלו
      const resumed = await pkgs.startPackagePurchase({ userId: userA, hours: 7, clientKey: key, provider });
      assert.equal(resumed.paymentId, started.paymentId);
      assert.equal(resumed.amountAgorot, 42000);
      await provider.completeCheckout(started.providerPaymentId!, "success");
      const done = await pkgs.finalizePackagePayment({ paymentId: started.paymentId, provider });
      assert.equal(done.outcome, "PACKAGE_ACTIVATED");
      const card = await prisma.hoursPackage.findUniqueOrThrow({ where: { id: done.packageId } });
      assert.equal(card.hours, 7);
      assert.equal(card.pricePaidAgorot, 42000);
      assert.ok((await prisma.auditLog.count({ where: { entityType: "PackageCatalogItem", entityId: seven.id } })) >= 2);
    } finally {
      await prisma.packageCatalogItem.deleteMany({ where: { id: { notIn: original.map((c) => c.id) } } });
      await save(original);
    }
  });

  test("קטלוג: מחיר שאינו חיובי, שעות לא תקינות, שם ריק או שתי כרטיסיות פעילות לאותן שעות נדחים ואינם משנים דבר", async () => {
    const catalog = await import("@/lib/payments/catalog-db");
    const original = await catalog.listCatalog();
    const bad = [
      { name: "חינם", hours: 3, priceAgorot: 0 },
      { name: "שעות", hours: 0, priceAgorot: 1000 },
      { name: "חלקי", hours: 2.5, priceAgorot: 1000 },
      { name: " ", hours: 3, priceAgorot: 1000 },
      { name: "כפולה", hours: 5, priceAgorot: 1000 },
    ];
    for (const b of bad) {
      await assert.rejects(() => catalog.saveCatalog({ adminId, cards: [...original, { ...b, workshop: false, active: true }] }), { code: "INVALID" }, b.name);
    }
    assert.deepEqual(await catalog.listCatalog(), original);
  });

  test("כרטיסייה: לא נפתחת רכישה בסכום גבוה מהסכום שאושר", async () => {
    const price = (await prisma.packageCatalogItem.findFirstOrThrow({ where: { hours: 10, workshop: false, active: true } })).priceAgorot;
    const open = (expectedAmountAgorot: number) => pkgs.startPackagePurchase({ userId: userA, hours: 10, clientKey: nextKey(), provider, expectedAmountAgorot });
    await assert.rejects(() => open(price - 100), { code: "PLAN_CHANGED" });
    // לא נשארת רכישה פתוחה בסכום שלא אושר
    assert.equal(await prisma.payment.count({ where: { userId: userA, purpose: "PACKAGE" } }), 0);
    assert.equal((await open(price)).amountAgorot, price);
    // המשך רכישה קיימת נבדק גם הוא
    await assert.rejects(() => open(price - 100), { code: "PLAN_CHANGED" });
  });
});
