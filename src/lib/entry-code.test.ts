import { after, before, beforeEach, describe, mock, test } from "node:test";
import { dayLimit } from "@/lib/shabbat/rules";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

// קוד הכניסה מול PostgreSQL מקומי ייעודי (ENTRYCODE_TEST_DATABASE_URL, מסד *_test בלבד), ספק תשלום מדומה ונתיבי
// ה-API האמיתיים. אין שליחת מייל אמיתית: ספק המייל מוחלף ברשימה בזיכרון.
const testUrl = process.env.ENTRYCODE_TEST_DATABASE_URL;
const HOUR = 3_600_000;
const CODE = "007#*aB";

const monday = (() => {
  const d = new Date(Date.now() + 14 * 24 * HOUR);
  while (d.getUTCDay() !== 1 || dayLimit(d.toISOString().slice(0, 10))) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
})();

describe("קוד כניסה לקפסולה: מול PostgreSQL מקומי", { skip: !testUrl && "ENTRYCODE_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let entry: typeof import("@/lib/entry-code");
  let delivery: typeof import("@/lib/entry-code-delivery");
  let pay: typeof import("@/lib/payments/booking-payment");
  let shifts: typeof import("@/lib/shifts/purchase");
  let provider: import("@/lib/payments/testing/mock-provider").MockPaymentProvider;
  const ids: Record<string, string> = {};
  let sessionUser: string | null = null;
  let slot = 8;
  let n = 0;
  const key = () => `code-${Date.now()}-${n++}-abcdefgh`;
  const sent: { to: string; subject: string; text: string; html?: string }[] = [];
  let failSend = false;
  const send = (async (msg: (typeof sent)[number]) => {
    if (failSend) throw new Error("resend_500");
    sent.push(msg);
    return {};
  }) as typeof import("@/lib/email").sendEmail;

  async function wipe() {
    await prisma.entryCodeGrant.deleteMany({});
    await prisma.systemSetting.deleteMany({});
    await prisma.paymentAttempt.deleteMany({});
    await prisma.refund.deleteMany({});
    await prisma.debt.deleteMany({});
    await prisma.shiftCharge.deleteMany({});
    await prisma.shiftOccurrence.deleteMany({});
    await prisma.shift.deleteMany({});
    await prisma.payment.deleteMany({});
    await prisma.appointment.deleteMany({});
    await prisma.mockProviderRecord.deleteMany({});
  }

  before(async () => {
    const parsed = new URL(testUrl!);
    if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test")) throw new Error("מסד בדיקות מקומי בלבד");
    process.env.DATABASE_URL = testUrl;
    process.env.FINANCE_ADMIN_ENABLED = "true";
    mock.module("@/auth", { namedExports: { auth: async () => (sessionUser ? { user: { id: sessionUser } } : null) } });
    ({ prisma } = (await import("@/lib/prisma")) as { prisma: PrismaClient });
    entry = await import("@/lib/entry-code");
    delivery = await import("@/lib/entry-code-delivery");
    pay = await import("@/lib/payments/booking-payment");
    shifts = await import("@/lib/shifts/purchase");
    const { MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider");
    const { PrismaMockStore } = await import("@/lib/payments/mock-store");
    provider = new MockPaymentProvider("entry-code-test-secret-0123456789", new PrismaMockStore(prisma));
    await (await import("@/lib/rooms-db")).ensureRooms();
  });

  beforeEach(async () => {
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "code " } } });
    const window = { name: "בוקר", startMinutes: 420, endMinutes: 660, monthlyPriceAgorot: 48000, workshopMonthlyPriceAgorot: 96000, active: true, sortOrder: 1 };
    await prisma.shiftWindow.upsert({ where: { id: "MORNING" }, update: window, create: { id: "MORNING", ...window } });
    const mk = async (k: string, extra: Record<string, unknown> = {}) => {
      ids[k] = (await prisma.user.create({ data: { name: `code ${k}`, email: `code-${k}@test.local`, gender: "MALE", status: "APPROVED", adultDeclaredAt: new Date(), ...extra } as never })).id;
    };
    await mk("a");
    await mk("b");
    await mk("nomail", { email: null });
    await mk("admin", { role: "ADMIN" });
    sent.length = 0;
    failSend = false;
    sessionUser = null;
    slot = 8;
  });

  after(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "code " } } });
    await prisma.$disconnect();
  });

  const hold = (userId = ids.a, source: "WEB" | "ADMIN" = "WEB") => {
    const start = new Date(`${monday}T${String(slot++).padStart(2, "0")}:00:00Z`);
    return pay.holdRoom({ userId, roomKey: "ROOM3", startTime: start, endTime: new Date(start.getTime() + HOUR), source });
  };
  /** הזמנה מאושרת: לקוח בתשלום מדומה מאומת, מנהל בתשלום דחוי */
  async function confirmed(userId = ids.a, source: "WEB" | "ADMIN" = "WEB") {
    const h = await hold(userId, source);
    if (source === "WEB") {
      const started = await pay.startBookingPayment({ appointmentId: h.id, userId, provider, useBalance: false });
      await provider.completeCheckout(started.providerPaymentId, "success");
      await pay.finalizePayment({ paymentId: started.paymentId, provider });
    } else {
      const price = (await pay.quoteHold({ appointmentId: h.id, userId, useBalance: false })).cashAgorot;
      await pay.settleHoldByAdmin({ appointmentId: h.id, adminId: ids.admin, method: "DEFERRED", provider, pricing: { mode: "REGULAR" }, expectedFinalAgorot: price });
    }
    return h.id;
  }
  const booking = (appointmentId: string) => ({ kind: "BOOKING" as const, appointmentId });
  const sendWith = (d: { grantId: string; token: string }, viewerId: string, over: { isAdmin?: boolean; now?: Date } = {}) =>
    delivery.sendEntryCodeEmail({ ...d, viewerId, isAdmin: false, ...over }, send);

  // ───────────── הגדרה ─────────────

  test("הקוד נשמר כמחרוזת (אפסים מובילים, # ו-*), מתעדכן מיד, ואינו נרשם ביומן הביקורת", async () => {
    assert.equal(await entry.getEntryCode(), null);
    await entry.setEntryCode(ids.admin, ` ${CODE} `);
    assert.equal(await entry.getEntryCode(), CODE);
    await entry.setEntryCode(ids.admin, "0000");
    assert.equal(await entry.getEntryCode(), "0000");
    for (const bad of ["12א", "1 2", "1".repeat(21), 1234, undefined]) await assert.rejects(entry.setEntryCode(ids.admin, bad), entry.EntryCodeError);
    assert.equal(await entry.getEntryCode(), "0000");
    await entry.setEntryCode(ids.admin, "");
    assert.equal(await entry.getEntryCode(), null);
    const audit = await prisma.auditLog.findMany({ where: { entityType: "SystemSetting", adminId: ids.admin } });
    assert.equal(audit.length, 3);
    assert.ok(!JSON.stringify(audit).includes("007"));
  });

  test("נתיב ההגדרה: מנהל בלבד (401 אורח, 403 לקוח ומנהל חסום), ו-PUT רק מאותו מקור", async () => {
    const route = await import("@/app/api/admin/settings/entry-code/route");
    const put = (code: string, site = "same-origin") =>
      route.PUT(new Request("http://test.local/api", { method: "PUT", headers: { "Content-Type": "application/json", "sec-fetch-site": site }, body: JSON.stringify({ code }) }));
    for (const [user, status] of [[null, 401], ["a", 403]] as const) {
      sessionUser = user ? ids[user] : null;
      assert.equal((await route.GET()).status, status);
      assert.equal((await put("1111")).status, status);
    }
    assert.equal(await entry.getEntryCode(), null);
    sessionUser = ids.admin;
    assert.equal((await put(CODE, "cross-site")).status, 403);
    assert.equal((await put("אבג")).status, 400);
    assert.equal((await put(CODE)).status, 200);
    const got = await route.GET();
    assert.equal(got.headers.get("cache-control"), "no-store");
    assert.deepEqual(await got.json(), { code: CODE });
    await prisma.user.update({ where: { id: ids.admin }, data: { status: "BLOCKED" } });
    assert.equal((await route.GET()).status, 403);
  });

  // ───────────── חשיפה למזמין ─────────────

  test("אין חשיפה לפני אישור ובתשלום שנכשל; אחרי תשלום מאומת: פעם אחת בלבד", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const h = await hold();
    assert.equal(await delivery.revealEntryCode(booking(h.id), ids.a), null, "החזקה אינה הזמנה");

    const failed = await pay.startBookingPayment({ appointmentId: h.id, userId: ids.a, provider, useBalance: false });
    await provider.completeCheckout(failed.providerPaymentId, "failure");
    await pay.finalizePayment({ paymentId: failed.paymentId, provider });
    assert.equal(await delivery.revealEntryCode(booking(h.id), ids.a), null, "תשלום שנכשל");
    assert.equal(await prisma.entryCodeGrant.count(), 0, "ניסיון מוקדם אינו צורך את החשיפה");

    const ok = await pay.startBookingPayment({ appointmentId: h.id, userId: ids.a, provider, useBalance: false });
    await provider.completeCheckout(ok.providerPaymentId, "success");
    await pay.finalizePayment({ paymentId: ok.paymentId, provider });
    const reveal = await delivery.revealEntryCode(booking(h.id), ids.a);
    assert.equal(reveal?.code, CODE);
    assert.ok(reveal?.email);
    assert.equal(await delivery.revealEntryCode(booking(h.id), ids.a), null, "רענון או כניסה חוזרת");
    const stored = await prisma.entryCodeGrant.findFirstOrThrow();
    assert.ok(!JSON.stringify(stored).includes(reveal!.email!.token), "האסימון נשמר כ-hash בלבד");
  });

  test("לא לאחר, לא אחרי חלון האישור, לא להזמנה שקדמה למנגנון ולא להזמנה שבוטלה", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const id = await confirmed();
    assert.equal(await delivery.revealEntryCode(booking(id), ids.b), null);
    assert.equal(await delivery.revealEntryCode(booking(id), ids.a, new Date(Date.now() + delivery.CONFIRM_WINDOW_MS + 60_000)), null);
    await prisma.$executeRaw`UPDATE "Appointment" SET "confirmedAt" = NULL WHERE "id" = ${id}`;
    assert.equal(await delivery.revealEntryCode(booking(id), ids.a), null);
    const cancelled = await confirmed();
    await prisma.appointment.update({ where: { id: cancelled }, data: { status: "CANCELLED" } });
    assert.equal(await delivery.revealEntryCode(booking(cancelled), ids.a), null);
    assert.equal(await prisma.entryCodeGrant.count(), 0);
  });

  test("עדכון מאוחר של הזמנה מאושרת אינו מחדש את מועד האישור", async () => {
    const id = await confirmed();
    const before = (await prisma.appointment.findUniqueOrThrow({ where: { id } })).confirmedAt;
    assert.ok(before && Math.abs(Date.now() - before.getTime()) < 60_000, "נשמר ב-UTC");
    await prisma.appointment.update({ where: { id }, data: { status: "CONFIRMED", notes: "x" } });
    assert.deepEqual((await prisma.appointment.findUniqueOrThrow({ where: { id } })).confirmedAt, before);
  });

  test("בלי קוד מוגדר: ההזמנה מושלמת ולא מוצג דבר, גם אם הקוד יוגדר לפני רענון", async () => {
    const id = await confirmed();
    assert.equal(await delivery.revealEntryCode(booking(id), ids.a), null);
    await entry.setEntryCode(ids.admin, CODE);
    assert.equal(await delivery.revealEntryCode(booking(id), ids.a), null);
    assert.equal((await prisma.appointment.findUniqueOrThrow({ where: { id } })).status, "CONFIRMED");
  });

  test("משתמש בלי מייל מקבל קוד בלי כפתור שליחה", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const id = await confirmed(ids.nomail);
    assert.deepEqual(await delivery.revealEntryCode(booking(id), ids.nomail), { code: CODE, email: null });
  });

  // ───────────── מייל ─────────────

  test("שליחה: רק אחרי לחיצה, לבעל ההזמנה, עם הקוד העדכני; הגבלת שליחות חוזרות וטיפול בכשל", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const id = await confirmed();
    const { email } = (await delivery.revealEntryCode(booking(id), ids.a))!;
    assert.equal(sent.length, 0, "אין שליחה אוטומטית");

    assert.deepEqual(await sendWith(email!, ids.b), { ok: false, reason: "INVALID" });
    assert.deepEqual(await sendWith({ ...email!, token: "wrong" }, ids.a), { ok: false, reason: "INVALID" });

    failSend = true;
    assert.deepEqual(await sendWith(email!, ids.a), { ok: false, reason: "FAILED" });
    failSend = false;

    await entry.setEntryCode(ids.admin, "*9#Qq");
    assert.deepEqual(await sendWith(email!, ids.a), { ok: true });
    assert.equal(sent[0].to, "code-a@test.local");
    assert.ok(sent[0].text.includes("*9#Qq") && sent[0].html!.includes("*9#Qq") && !sent[0].text.includes(CODE));

    assert.deepEqual(await sendWith(email!, ids.a), { ok: false, reason: "TOO_SOON" });
    const later = (minutes: number) => ({ now: new Date(Date.now() + minutes * 60_000) });
    assert.deepEqual(await sendWith(email!, ids.a, later(2)), { ok: true });
    assert.deepEqual(await sendWith(email!, ids.a, later(4)), { ok: true });
    assert.deepEqual(await sendWith(email!, ids.a, later(6)), { ok: false, reason: "LIMIT" });
    assert.deepEqual(await sendWith(email!, ids.a, later(31)), { ok: false, reason: "INVALID" }, "האסימון פג");
    assert.equal(sent.length, 3);
  });

  test("לחיצות מקבילות שולחות מייל אחד", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const { email } = (await delivery.revealEntryCode(booking(await confirmed()), ids.a))!;
    const results = await Promise.all([sendWith(email!, ids.a), sendWith(email!, ids.a), sendWith(email!, ids.a)]);
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(sent.length, 1);
  });

  test("הזמנה שבוטלה אחרי החשיפה: לא נשלח", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const id = await confirmed();
    const { email } = (await delivery.revealEntryCode(booking(id), ids.a))!;
    await prisma.appointment.update({ where: { id }, data: { status: "CANCELLED" } });
    assert.deepEqual(await sendWith(email!, ids.a), { ok: false, reason: "INVALID" });
    assert.equal(sent.length, 0);
  });

  // ───────────── הזמנה ידנית על ידי מנהל ─────────────

  test("מנהל: אסימון בלבד (בלי הקוד), פעם אחת, והמייל נשלח ללקוח; אין כפתור בלי מייל או להזמנת הלקוח עצמו", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const id = await confirmed(ids.a, "ADMIN");
    const d = await delivery.prepareAdminDelivery(booking(id), ids.admin);
    assert.ok(d);
    assert.ok(!JSON.stringify(d).includes(CODE));
    assert.equal(await delivery.prepareAdminDelivery(booking(id), ids.admin), null);
    assert.deepEqual(await sendWith(d, ids.admin), { ok: false, reason: "INVALID" }, "בלי הרשאת מנהל");
    assert.deepEqual(await sendWith(d, ids.admin, { isAdmin: true }), { ok: true });
    assert.deepEqual(sent.map((m) => m.to), ["code-a@test.local"]);

    assert.equal(await delivery.prepareAdminDelivery(booking(await confirmed(ids.nomail, "ADMIN")), ids.admin), null);
    assert.equal(await delivery.prepareAdminDelivery(booking(await confirmed(ids.a, "WEB")), ids.admin), null);
  });

  test("נתיבי ה-API: אין גישה לאורח; לקוח אינו מקבל אסימון מנהל; חשיפה ושליחה בבעלות בלבד", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const reveal = (await import("@/app/api/entry-code/reveal/route")).POST;
    const admin = (await import("@/app/api/admin/entry-code/route")).POST;
    const mail = (await import("@/app/api/entry-code/email/route")).POST;
    const req = (body: unknown, site = "same-origin") =>
      new Request("http://test.local/api", { method: "POST", headers: { "Content-Type": "application/json", "sec-fetch-site": site }, body: JSON.stringify(body) });
    const id = await confirmed(ids.a, "WEB");

    assert.equal((await reveal(req(booking(id)))).status, 401);
    assert.equal((await mail(req({ grantId: "x", token: "y" }))).status, 401);
    sessionUser = ids.b;
    assert.deepEqual(await (await reveal(req(booking(id)))).json(), { reveal: null });
    assert.equal((await admin(req(booking(id)))).status, 403);
    sessionUser = ids.a;
    assert.equal((await reveal(req(booking(id), "cross-site"))).status, 403);
    const res = await reveal(req(booking(id)));
    assert.equal(res.headers.get("cache-control"), "no-store");
    const body = await res.json();
    assert.equal(body.reveal.code, CODE);
    sessionUser = ids.b;
    assert.equal((await mail(req(body.reveal.email))).status, 403);
  });

  // ───────────── משמרת קבועה ─────────────

  test("משמרת: אין קוד לפני אימות התשלום; אחריו פעם אחת למזמין", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const started = await shifts.startShiftPurchase({ userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: monday, clientKey: key(), provider });
    const ref = { kind: "SHIFT" as const, paymentId: started.paymentId };
    assert.equal(await delivery.revealEntryCode(ref, ids.a), null);
    await provider.completeCheckout(started.providerPaymentId!, "success");
    await shifts.finalizeShiftPayment({ paymentId: started.paymentId, provider });
    assert.equal(await delivery.revealEntryCode(ref, ids.b), null);
    assert.equal((await delivery.revealEntryCode(ref, ids.a))?.code, CODE);
    assert.equal(await delivery.revealEntryCode({ kind: "SHIFT", shiftId: started.shiftId }, ids.a), null);
    // מפגש בודד של המשמרת אינו מוסר קוד
    const session = await prisma.appointment.findFirstOrThrow({ where: { userId: ids.a, source: "SHIFT", status: "CONFIRMED" } });
    assert.equal(await delivery.revealEntryCode(booking(session.id), ids.a), null);
  });

  test("משמרת שמנהל פתח ללקוח: כפתור שליחה למנהל; השעיה וחידוש פעילות אינם מחדשים חשיפה", async () => {
    await entry.setEntryCode(ids.admin, CODE);
    const quote = await shifts.quoteShiftPurchase({ userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: monday });
    const order = await shifts.createManualShiftOrder({ adminId: ids.admin, userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: monday, clientKey: key(), method: "DEFERRED", expectedTotalAgorot: quote.totalAgorot, environment: "SANDBOX" });
    const d = await delivery.prepareAdminDelivery({ kind: "SHIFT", shiftId: order.shiftId }, ids.admin);
    assert.ok(d);
    assert.deepEqual(await sendWith(d, ids.admin, { isAdmin: true }), { ok: true });
    assert.equal(sent[0].to, "code-a@test.local");

    const first = (await prisma.shift.findUniqueOrThrow({ where: { id: order.shiftId } })).activatedAt;
    await prisma.shift.update({ where: { id: order.shiftId }, data: { status: "SUSPENDED" } });
    await prisma.shift.update({ where: { id: order.shiftId }, data: { status: "ACTIVE" } });
    assert.deepEqual((await prisma.shift.findUniqueOrThrow({ where: { id: order.shiftId } })).activatedAt, first);
  });
});
