import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

// רכישה מקוונת של משמרת בעסקה אחת (Grow דרך Make, כאן ספק מדומה) מול PostgreSQL מקומי ייעודי (SHIFTPURCHASE_TEST_DATABASE_URL,
// מסד *_test בלבד): הצלחה, כישלון, רכישה מקבילית, פקיעה, תשלום מאוחר, webhook כפול, חידוש, תשלום ידני ושאין חוב/חסד/השעיה.
const testUrl = process.env.SHIFTPURCHASE_TEST_DATABASE_URL;
const NOW = new Date("2027-02-15T03:00:00Z");
const START = "2027-02-22"; // יום שני
const PRICE = 48000; // מחיר קבוצת 4 מפגשים (משמרת בוקר)
const TOTAL = PRICE * 3;
const SECRET = "shift-purchase-test-secret-0123456789";
const MIN = 60_000;

describe("רכישה מקוונת של משמרת: מול PostgreSQL מקומי", { skip: !testUrl && "SHIFTPURCHASE_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let buy: typeof import("@/lib/shifts/purchase");
  let svc: typeof import("@/lib/shifts/testing/legacy-shift");
  let life: typeof import("@/lib/shifts/lifecycle");
  let bill: typeof import("@/lib/shifts/maintenance");
  let views: typeof import("@/lib/shifts/views");
  let pay: typeof import("@/lib/payments/booking-payment");
  let MockPaymentProvider: typeof import("@/lib/payments/testing/mock-provider").MockPaymentProvider;
  let PrismaMockStore: typeof import("@/lib/payments/mock-store").PrismaMockStore;
  let recovery: typeof import("@/lib/payments/recovery");
  let provider: InstanceType<typeof MockPaymentProvider>;
  const ids: Record<string, string> = {};
  let n = 0;
  let phoneSeq = 0;
  const key = () => `buy-${Date.now()}-${n++}-abcdefgh`;

  async function wipe() {
    await prisma.auditLog.deleteMany({}).catch(() => undefined);
    await prisma.paymentAnomaly.deleteMany({});
    await prisma.paymentAttempt.deleteMany({});
    await prisma.webhookEvent.deleteMany({});
    await prisma.refund.deleteMany({});
    await prisma.shiftChangeRequest.deleteMany({});
    await prisma.creditUsage.deleteMany({});
    await prisma.credit.deleteMany({});
    await prisma.shiftCharge.deleteMany({});
    await prisma.shiftOccurrence.deleteMany({});
    await prisma.shift.deleteMany({});
    await prisma.cronRun.deleteMany({});
    await prisma.appointment.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.mockProviderRecord.deleteMany({});
  }

  before(async () => {
    const parsed = new URL(testUrl!);
    if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test")) throw new Error("מסד בדיקות מקומי בלבד");
    process.env.DATABASE_URL = testUrl;
    ({ prisma } = (await import("@/lib/prisma")) as { prisma: PrismaClient });
    buy = await import("@/lib/shifts/purchase");
    svc = await import("@/lib/shifts/testing/legacy-shift");
    life = await import("@/lib/shifts/lifecycle");
    bill = await import("@/lib/shifts/maintenance");
    views = await import("@/lib/shifts/views");
    pay = await import("@/lib/payments/booking-payment");
    recovery = await import("@/lib/payments/recovery");
    ({ MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider"));
    ({ PrismaMockStore } = await import("@/lib/payments/mock-store"));
    await (await import("@/lib/rooms-db")).ensureRooms();
  });

  beforeEach(async () => {
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "buy " } } });
    const windows = [["MORNING", "בוקר", 7, 11, PRICE], ["NOON", "צהריים", 11, 15, 52500]] as const;
    for (const [i, [id, name, from, to, price]] of windows.entries()) {
      const data = { name, startMinutes: from * 60, endMinutes: to * 60, monthlyPriceAgorot: price, workshopMonthlyPriceAgorot: price * 2, active: true, sortOrder: i + 1 };
      await prisma.shiftWindow.upsert({ where: { id }, update: data, create: { id, ...data } });
    }
    const mk = async (k: string, extra: Record<string, unknown> = {}) => {
      ids[k] = (await prisma.user.create({ data: { name: `buy ${k}`, email: `buy-${k}@test.local`, phone: `0509${String(1000000 + ++phoneSeq)}`, gender: "MALE", status: "APPROVED", adultDeclaredAt: new Date(), ...extra } as never })).id;
    };
    await mk("a");
    await mk("b");
    await mk("pending", { status: "PENDING" });
    await mk("blocked", { status: "BLOCKED" });
    await mk("admin", { role: "ADMIN" });
    provider = new MockPaymentProvider(SECRET, new PrismaMockStore(prisma));
  });

  after(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "buy " } } });
    await prisma.$disconnect();
  });

  const start = (over: Partial<Parameters<typeof buy.startShiftPurchase>[0]> = {}) =>
    buy.startShiftPurchase({ userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: START, clientKey: key(), provider, now: NOW, ...over });
  const fin = (paymentId: string, now = NOW) => buy.finalizeShiftPayment({ paymentId, provider, now });
  const paid = async (paymentId: string) => provider.completeCheckout((await prisma.payment.findUniqueOrThrow({ where: { id: paymentId } })).providerPaymentId!, "success");
  const charges = (shiftId: string) => prisma.shiftCharge.findMany({ where: { shiftId }, orderBy: { month: "asc" } });
  const minutes = (m: number) => new Date(NOW.getTime() + m * MIN);

  test("רכישה: משמרת PENDING, 12 מפגשים שמורים, עסקה אחת במחיר הכולל, ו-3 שורות פריסה ממתינות", async () => {
    const s = await start();
    assert.equal(s.totalAgorot, TOTAL);
    assert.equal(s.maxPayments, 3);
    assert.ok(s.checkoutUrl || s.providerPaymentId);
    const shift = await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId }, include: { occurrences: true } });
    assert.equal(shift.status, "PENDING");
    assert.equal(shift.purchasePaymentId, s.paymentId);
    assert.equal(shift.occurrences.filter((o) => o.status === "SCHEDULED").length, 12);
    const appts = await prisma.appointment.findMany({ where: { id: { in: shift.occurrences.map((o) => o.appointmentId!).filter(Boolean) } } });
    assert.ok(appts.every((a) => a.status === "PENDING_PAYMENT" && a.source === "SHIFT" && a.holdExpiresAt));
    assert.equal(await prisma.payment.count(), 1);
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } });
    assert.equal(p.purpose, "SHIFT_PURCHASE");
    assert.equal(p.amountAgorot, TOTAL);
    assert.deepEqual((await charges(s.shiftId)).map((c) => [c.month, c.status, c.amountAgorot, c.paymentId]), [["S1", "PENDING", PRICE, null], ["S2", "PENDING", PRICE, null], ["S3", "PENDING", PRICE, null]]);
  });

  test("מספר תשלומים מרבי לפי הסכום הכולל (גם בחידוש, שעובר באותו מסלול): 1 עד 500 ₪, 2 עד פחות מ-1,000 ₪, 3 מ-1,000 ₪", async () => {
    const sent: Record<string, string>[] = [];
    const spy = new Proxy(provider, {
      get(target, k) {
        if (k === "createPaymentRequest") {
          return async (input: { metadata?: Record<string, string> }) => {
            sent.push(input.metadata ?? {});
            return (target as never as { createPaymentRequest: (i: unknown) => Promise<unknown> }).createPaymentRequest(input);
          };
        }
        const v = Reflect.get(target, k, target);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as typeof provider;
    // מחיר קבוצה x3 = סכום כולל: 49,998 (1) | 50,001 (2) | 99,999 (2) | 100,002 (3)
    for (const [group, total, want] of [[16666, 49998, 1], [16667, 50001, 2], [33333, 99999, 2], [33334, 100002, 3]] as const) {
      await wipe();
      await prisma.shiftWindow.update({ where: { id: "MORNING" }, data: { monthlyPriceAgorot: group } });
      const q = await buy.quoteShiftPurchase({ userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: START, now: NOW });
      assert.equal(q.totalAgorot, total);
      assert.equal(q.maxPayments, want, String(total));
      const st = await buy.startShiftPurchase({ userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: START, clientKey: key(), provider: spy, now: NOW });
      assert.equal(st.maxPayments, want);
      assert.equal(sent.at(-1)?.maxPayments, String(want), `ספק: ${total}`);
    }
    await prisma.shiftWindow.update({ where: { id: "MORNING" }, data: { monthlyPriceAgorot: PRICE } });
  });

  test("הצלחה: אימות מלא מפעיל את המשמרת אטומית, שלושת החיובים נסגרים, עסקה אחת נספרת, ולא נוצר חוב/חסד/השעיה", async () => {
    const s = await start();
    assert.equal((await fin(s.paymentId)).outcome, "PENDING");
    await paid(s.paymentId);
    const r = await fin(s.paymentId, minutes(5));
    assert.equal(r.outcome, "SHIFT_ACTIVATED");
    const shift = await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } });
    assert.equal(shift.status, "ACTIVE");
    assert.equal(shift.holdExpiresAt, null);
    const c = await charges(s.shiftId);
    assert.ok(c.every((x) => x.status === "PAID" && x.paymentId === null && x.manualPaidOn === null && x.paidAt));
    assert.equal(await prisma.payment.count({ where: { status: "SUCCEEDED" } }), 1);
    assert.equal(await prisma.appointment.count({ where: { source: "SHIFT", status: "CONFIRMED" } }), 12);
    assert.equal(await prisma.debt.count(), 0);
    // התחזוקה היומית הרבה אחרי הרכישה: אין איחור, חסד או השעיה
    const run = await bill.runShiftMaintenance({ trigger: "test", now: new Date("2027-04-30T09:00:00Z") });
    assert.ok(run.outcome === "DONE");
    if (run.outcome === "DONE") assert.deepEqual(run.summary, { ended: 0, makeupGranted: 0, errors: 0 });
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).status, "ACTIVE");
    // לקוח: סימון רכישה בעסקה אחת
    const view = (await views.getMyShifts({ userId: ids.a, now: minutes(10) })).shifts[0];
    assert.equal(view.onlinePurchase, true);
  });

  test("webhook כפול ובדיקה חוזרת אינם מפעילים פעמיים ואינם יוצרים עסקה נוספת", async () => {
    const s = await start();
    await paid(s.paymentId);
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } });
    const hook = provider.buildWebhook({ eventId: "evt-1", type: "payment.updated", providerPaymentId: p.providerPaymentId! });
    const first = await pay.handlePaymentWebhook({ provider, rawBody: hook.rawBody, headers: hook.headers, now: NOW });
    const second = await pay.handlePaymentWebhook({ provider, rawBody: hook.rawBody, headers: hook.headers, now: NOW });
    assert.equal(first.outcome, "PROCESSED");
    assert.equal(first.finalize?.outcome, "SHIFT_ACTIVATED");
    assert.equal(second.outcome, "DUPLICATE");
    // התראה חדשה על אותה עסקה (אירוע אחר) וקריאות מקבילות: אותה משמרת, בלי הפעלה נוספת
    const results = await Promise.all([fin(s.paymentId), fin(s.paymentId), pay.finalizePayment({ paymentId: s.paymentId, provider, now: NOW, recheck: true })]);
    assert.ok(results.every((r) => r.outcome === "ALREADY_ACTIVATED"));
    assert.equal(await prisma.shift.count({ where: { status: "ACTIVE" } }), 1);
    assert.equal(await prisma.payment.count(), 1);
  });

  test("הפעלה מקבילית של אותה עסקה (לפני שהופעלה) מפעילה פעם אחת בלבד", async () => {
    const s = await start();
    await paid(s.paymentId);
    const results = await Promise.all([fin(s.paymentId), fin(s.paymentId), fin(s.paymentId)]);
    assert.equal(results.filter((r) => r.outcome === "SHIFT_ACTIVATED").length, 1);
    assert.ok(results.every((r) => r.outcome === "SHIFT_ACTIVATED" || r.outcome === "ALREADY_ACTIVATED"));
    assert.equal(await prisma.appointment.count({ where: { source: "SHIFT", status: "CONFIRMED" } }), 12);
  });

  test("שחרור מקביל להפעלה/שחזור של תשלום מאוחר: תמיד מצב עקבי אחד (פעיל, 12 מפגשים מאושרים, 3 חיובים שולמו)", async () => {
    for (let i = 0; i < 4; i++) {
      await wipe();
      const s = await start();
      await paid(s.paymentId);
      const [, r] = await Promise.all([
        buy.releaseShiftPurchase({ shiftId: s.shiftId, reason: "purchase_expired", paymentFailureCode: "hold_expired", now: minutes(31) }),
        fin(s.paymentId, minutes(31)),
      ]);
      const final = await fin(s.paymentId, minutes(32));
      assert.ok(["SHIFT_ACTIVATED", "ALREADY_ACTIVATED"].includes(final.outcome), `outcome ${r.outcome} -> ${final.outcome}`);
      const shift = await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } });
      assert.equal(shift.status, "ACTIVE");
      assert.equal(await prisma.appointment.count({ where: { source: "SHIFT", status: "CONFIRMED" } }), 12);
      assert.equal(await prisma.appointment.count({ where: { source: "SHIFT", status: { not: "CONFIRMED" } } }), 0);
      assert.equal(await prisma.shiftOccurrence.count({ where: { shiftId: s.shiftId, status: "SCHEDULED" } }), 12);
      assert.ok((await charges(s.shiftId)).every((c) => c.status === "PAID"));
      assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } })).status, "SUCCEEDED");
    }
  });

  test("כישלון: התשלום נדחה, אין הפעלה; הלקוח יכול להמשיך בניסיון, ובפקיעה המפגשים משתחררים בלי חוב", async () => {
    const s = await start();
    await provider.completeCheckout((await prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } })).providerPaymentId!, "failure");
    assert.equal((await fin(s.paymentId, minutes(1))).outcome, "PAYMENT_FAILED");
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).status, "PENDING");
    const r = await buy.expireStaleShiftPurchases({ provider, now: minutes(31) });
    assert.equal(r.released, 1);
    const shift = await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } });
    assert.deepEqual([shift.status, shift.cancelReason], ["CANCELLED", "purchase_expired"]);
    assert.ok((await charges(s.shiftId)).every((c) => c.status === "WAIVED"));
    assert.equal(await prisma.appointment.count({ where: { status: "CONFIRMED" } }), 0);
    assert.equal(await prisma.debt.count(), 0);
    // כישלון/שחרור אינו נחשב חוב משמרת בתמונה הכספית
    const unpaid = await prisma.shiftCharge.count({ where: { status: { in: ["PENDING", "FAILED", "UNKNOWN"] } } });
    assert.equal(unpaid, 0);
  });

  test("רכישה כפולה: אותו מפתח מחזיר אותה רכישה; רכישה פתוחה אחרת נחסמת; ללקוח אחר אותה משמרת נחסמת", async () => {
    const k = key();
    const a1 = await start({ clientKey: k });
    const a2 = await start({ clientKey: k });
    assert.equal(a2.paymentId, a1.paymentId);
    assert.equal(a2.shiftId, a1.shiftId);
    // אותה משמרת בלי מפתח זהה: ממשיכים את הפתוחה
    const a3 = await start({ clientKey: key() });
    assert.equal(a3.paymentId, a1.paymentId);
    assert.equal(a3.resumed, true);
    // רכישה אחרת בזמן שיש פתוחה
    await assert.rejects(start({ windowId: "NOON" }), (e: Error & { code?: string }) => e.code === "PURCHASE_OPEN");
    // לקוח אחר, אותה משמרת, בזמן שההחזקה בתוקף
    await assert.rejects(start({ userId: ids.b }), /תפוס|התנגשויות/);
    assert.equal(await prisma.payment.count(), 1);
    assert.equal(await prisma.shift.count(), 1);
  });

  test("רכישה מקבילית של שני לקוחות על אותה משמרת: בדיוק אחד מצליח", async () => {
    const res = await Promise.allSettled([start({ userId: ids.a }), start({ userId: ids.b })]);
    assert.equal(res.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(await prisma.shift.count(), 1);
    assert.equal(await prisma.appointment.count({ where: { source: "SHIFT" } }), 12);
  });

  test("תפוגה: החזקה שפקעה אינה חוסמת גם לפני הניקוי, וניקוי משחרר את המשמרת", async () => {
    await start();
    // אחרי 31 דקות (לפני ניקוי): לקוח אחר יכול לרכוש את אותה משמרת
    const b = await start({ userId: ids.b, now: minutes(31) });
    assert.equal(b.status, "PENDING");
    // ניקוי החזקה של הלקוח הראשון
    const sweep = await buy.expireStaleShiftPurchases({ provider, now: minutes(32) });
    assert.equal(sweep.released, 1);
    assert.equal(await prisma.shift.count({ where: { status: "PENDING" } }), 1);
  });

  test("תשלום מאוחר אחרי שחרור: אם המשמרות עדיין פנויות המשמרת משוחזרת; אם נתפסו - החזר ידני וחריגה, ללא הפעלה", async () => {
    // א. משמרות פנויות: משוחזרת
    const s1 = await start();
    await buy.expireStaleShiftPurchases({ provider, now: minutes(31) });
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: s1.paymentId } })).status, "CANCELLED");
    await paid(s1.paymentId);
    assert.equal((await fin(s1.paymentId, minutes(40))).outcome, "SHIFT_ACTIVATED");
    const restored = await prisma.shift.findUniqueOrThrow({ where: { id: s1.shiftId } });
    assert.equal(restored.status, "ACTIVE");
    assert.equal(await prisma.appointment.count({ where: { source: "SHIFT", status: "CONFIRMED" } }), 12);
    assert.ok((await charges(s1.shiftId)).every((c) => c.status === "PAID"));
    assert.equal((await prisma.payment.findUniqueOrThrow({ where: { id: s1.paymentId } })).status, "SUCCEEDED");

    await wipe();
    // ב. נתפסו על ידי לקוח אחר: אין הפעלה, חריגה לטיפול
    const s2 = await start();
    await buy.expireStaleShiftPurchases({ provider, now: minutes(31) });
    const other = await start({ userId: ids.b, now: minutes(35) });
    await paid(s2.paymentId);
    const r = await fin(s2.paymentId, minutes(50));
    assert.equal(r.outcome, "PAYMENT_REVIEW");
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s2.shiftId } })).status, "CANCELLED");
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: other.shiftId } })).status, "PENDING");
    assert.equal(await prisma.paymentAnomaly.count({ where: { paymentId: s2.paymentId, kind: "PAID_AFTER_CANCEL" } }), 1);
    // קריאה חוזרת אינה יוצרת חריגה נוספת ואינה מפעילה
    assert.equal((await fin(s2.paymentId, minutes(55))).outcome, "PAYMENT_REVIEW");
    assert.equal(await prisma.paymentAnomaly.count({ where: { paymentId: s2.paymentId } }), 1);
  });

  test("ביטול רכישה על ידי הלקוח משחרר; תשלום בקישור שבוטל אינו מפעיל אוטומטית אלא מסומן לבדיקה", async () => {
    const s = await start();
    const cancelled = await buy.cancelShiftPurchase({ userId: ids.a, shiftId: s.shiftId, provider, now: minutes(2) });
    assert.equal(cancelled.cancelled, true);
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).status, "CANCELLED");
    // משמרות פנויות מיד
    const again = await start({ userId: ids.b, now: minutes(3) });
    assert.equal(again.status, "PENDING");
    // לקוח אחר אינו יכול לבטל
    await assert.rejects(buy.cancelShiftPurchase({ userId: ids.a, shiftId: again.shiftId, provider, now: minutes(4) }), /לא נמצאה/);
    // תשלום מאוחר בקישור שבוטל
    await paid(s.paymentId);
    assert.equal((await fin(s.paymentId, minutes(5))).outcome, "PAYMENT_REVIEW");
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).status, "CANCELLED");
  });

  test("ביטול רכישה ששולמה בינתיים אינו משחרר: המשמרת מופעלת", async () => {
    const s = await start();
    await paid(s.paymentId);
    const r = await buy.cancelShiftPurchase({ userId: ids.a, shiftId: s.shiftId, provider, now: minutes(2) });
    assert.deepEqual([r.cancelled, r.outcome], [false, "SHIFT_ACTIVATED"]);
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).status, "ACTIVE");
  });

  test("התאוששות: התשלום הממתין נסרק ומופעל; משמרת שוחררה בפקיעה נסרקת גם היא", async () => {
    const s = await start();
    await paid(s.paymentId);
    const sum = await recovery.runPaymentRecovery({ provider, now: minutes(10) });
    assert.equal(sum.outcomes.SHIFT_ACTIVATED, 1);
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).status, "ACTIVE");
    await wipe();
    const s2 = await start();
    await buy.expireStaleShiftPurchases({ provider, now: minutes(31) });
    await paid(s2.paymentId);
    const sum2 = await recovery.runPaymentRecovery({ provider, now: minutes(60) });
    assert.equal(sum2.outcomes.SHIFT_ACTIVATED, 1);
  });

  test("אימות: סכום שונה אצל הספק אינו מפעיל (AMOUNT_MISMATCH)", async () => {
    const s = await start();
    const p = await prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } });
    await paid(s.paymentId);
    await prisma.payment.update({ where: { id: p.id }, data: { amountAgorot: TOTAL - 100 } });
    assert.equal((await fin(s.paymentId, minutes(1))).outcome, "AMOUNT_MISMATCH");
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } })).status, "PENDING");
  });

  test("זכאות: כל לקוח מאושר רשאי; ממתין, חסום, או שלא הצהיר 18+, נחסם", async () => {
    await assert.rejects(start({ userId: ids.pending }), { reason: "NOT_APPROVED" });
    await assert.rejects(start({ userId: ids.blocked }), { reason: "NOT_APPROVED" });
    await prisma.user.update({ where: { id: ids.a }, data: { adultDeclaredAt: null } });
    await assert.rejects(start(), /18/);
  });

  test("חידוש עצמאי: משמרת חדשה ממתינה מהשבוע שאחרי הסיום, עם אישור מפורש בלבד, ואחרי תשלום פעילה", async () => {
    const s = await start();
    await paid(s.paymentId);
    await fin(s.paymentId, minutes(1));
    const old = await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } });
    const later = new Date("2027-04-20T03:00:00Z");
    await assert.rejects(buy.startShiftRenewal({ userId: ids.a, shiftId: s.shiftId, confirm: false, clientKey: key(), provider, now: later }), /אישור מפורש/);
    await assert.rejects(buy.startShiftRenewal({ userId: ids.b, shiftId: s.shiftId, confirm: true, clientKey: key(), provider, now: later }), /לא נמצאה/);
    const k = key();
    const renewal = await buy.startShiftRenewal({ userId: ids.a, shiftId: s.shiftId, confirm: true, clientKey: k, provider, now: later });
    const again = await buy.startShiftRenewal({ userId: ids.a, shiftId: s.shiftId, confirm: true, clientKey: k, provider, now: later });
    assert.equal(again.paymentId, renewal.paymentId);
    const fresh = await prisma.shift.findUniqueOrThrow({ where: { id: renewal.shiftId } });
    assert.equal(fresh.renewedFromShiftId, s.shiftId);
    assert.equal(fresh.status, "PENDING");
    assert.ok(fresh.startDate > old.endDate);
    await paid(renewal.paymentId);
    assert.equal((await fin(renewal.paymentId, new Date(later.getTime() + 5 * MIN))).outcome, "SHIFT_ACTIVATED");
    assert.equal(await prisma.shift.count({ where: { status: "ACTIVE" } }), 2);
  });

  test("משמרת קיימת מההסדר הקודם: ללא עסקה מקוונת, ותיעוד תשלום שהתקבל ממשיך לעבוד בלי איחור או חסד", async () => {
    const res = await svc.createLegacyShift({ userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: START, clientKey: key(), createdById: ids.admin, now: NOW });
    assert.equal(res.status, "ACTIVE");
    const shift = await prisma.shift.findUniqueOrThrow({ where: { id: res.shiftId } });
    assert.equal(shift.purchasePaymentId, null);
    const first = (await charges(res.shiftId)).find((c) => c.isFirst)!;
    await life.recordManualPayment({ chargeId: first.id, adminId: ids.admin, amountAgorot: PRICE, paidOn: "2027-02-15", reference: "מזומן", confirm: true, now: NOW });
    const after = await prisma.shiftCharge.findUniqueOrThrow({ where: { id: first.id } });
    assert.deepEqual([after.status, after.manualAmountAgorot], ["PAID", PRICE]);
    await bill.runShiftMaintenance({ trigger: "test", now: new Date("2027-03-25T09:00:00Z") });
    assert.deepEqual((await charges(res.shiftId)).map((c) => [c.status, c.graceUntil]), [["PAID", null], ["PENDING", null], ["PENDING", null]]);
    const view = (await views.getMyShifts({ userId: ids.a, now: NOW })).shifts[0];
    assert.equal(view.onlinePurchase, false);
  });

  test("מנהל פותח משמרת עבור לקוח באותה עסקה אחת: ממתינה עד אימות, נרשם ביומן, ואין תשלום ידני", async () => {
    await assert.rejects(start({ adminId: ids.b }), { code: "FORBIDDEN" }, "רק מנהל");
    const s = await start({ adminId: ids.admin });
    assert.equal(s.totalAgorot, TOTAL);
    const shift = await prisma.shift.findUniqueOrThrow({ where: { id: s.shiftId } });
    assert.deepEqual([shift.status, shift.userId, shift.createdById, shift.purchasePaymentId], ["PENDING", ids.a, ids.admin, s.paymentId]);
    const payment = await prisma.payment.findUniqueOrThrow({ where: { id: s.paymentId } });
    assert.deepEqual([payment.userId, payment.purpose, payment.amountAgorot], [ids.a, "SHIFT_PURCHASE", TOTAL]);
    assert.equal(await prisma.auditLog.count({ where: { action: "shift_purchase.opened_by_admin", entityId: s.paymentId, adminId: ids.admin } }), 1);
    // שורות הפריסה אינן ניתנות לסימון ידני, לפני התשלום ואחריו
    const first = (await charges(s.shiftId))[0];
    await assert.rejects(life.recordManualPayment({ chargeId: first.id, adminId: ids.admin, amountAgorot: first.amountAgorot, paidOn: "2027-02-15", confirm: true, now: NOW }), { code: "CONFLICT" });
    assert.equal((await charges(s.shiftId))[0].status, "PENDING");
    await paid(s.paymentId);
    assert.equal((await fin(s.paymentId, minutes(5))).outcome, "SHIFT_ACTIVATED");

    const later = new Date("2027-04-01T05:00:00Z");
    const renewal = await buy.startShiftRenewal({ adminId: ids.admin, shiftId: s.shiftId, confirm: true, clientKey: key(), provider, now: later });
    const next = await prisma.shift.findUniqueOrThrow({ where: { id: renewal.shiftId } });
    assert.deepEqual([next.status, next.userId, next.createdById, next.renewedFromShiftId], ["PENDING", ids.a, ids.admin, s.shiftId]);
    assert.equal(await prisma.payment.count({ where: { purpose: "SHIFT_PURCHASE" } }), 2);
    assert.equal(await prisma.debt.count(), 0);
  });

  test("לא נפתח חיוב בסכום גבוה מהסכום שאושר", async () => {
    await assert.rejects(start({ expectedAmountAgorot: TOTAL - 100 }), { code: "PLAN_CHANGED" });
    assert.equal(await prisma.payment.count(), 0);
    assert.equal(await prisma.shift.count(), 0);
    assert.equal((await start({ expectedAmountAgorot: TOTAL })).totalAgorot, TOTAL);
  });

  test("חידוש: הלקוח רואה את המחיר הנוכחי, ולא נפתח חיוב בסכום גבוה ממנו", async () => {
    const s = await start();
    await paid(s.paymentId);
    await fin(s.paymentId, minutes(5));
    const later = new Date("2027-04-01T05:00:00Z");
    const quote = await buy.quoteShiftRenewal({ userId: ids.a, shiftId: s.shiftId, now: later });
    assert.equal(quote.totalAgorot, TOTAL);
    const renew = (expectedAmountAgorot: number) => buy.startShiftRenewal({ userId: ids.a, shiftId: s.shiftId, confirm: true, clientKey: key(), provider, now: later, expectedAmountAgorot });
    await assert.rejects(renew(quote.totalAgorot - 100), { code: "PLAN_CHANGED" });
    assert.equal(await prisma.payment.count({ where: { purpose: "SHIFT_PURCHASE" } }), 1);
    assert.equal((await renew(quote.totalAgorot)).totalAgorot, TOTAL);
  });
});
