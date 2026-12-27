import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

// בדיקות מודל 12 המפגשים למשמרות מול PostgreSQL מקומי ייעודי (SESSIONS12_TEST_DATABASE_URL, מסד *_test בלבד):
// יצירה, שלושה תשלומים מראש, 1+2 במחיר כפול, חגים (לפני ואחרי היצירה), היעדרות, ביטול ע"י הקפסולה ומפגש חלופי,
// התנגשויות, חידוש, תצוגה, והמרת משמרות קיימות (dry-run, המרה, אידמפוטנטיות, בדיקה ידנית, שימור תשלומים).
const testUrl = process.env.SESSIONS12_TEST_DATABASE_URL;
const HOUR = 3600_000;
// יום שני 15.2.2027 = היום ותאריך ההתחלה
const NOW = new Date("2027-02-15T05:00:00Z");
const START = "2027-02-15";
const PRICE = 48000; // מחיר קבוצת 4 מפגשים (משמרת בוקר)

describe("משמרות: מודל 12 המפגשים מול PostgreSQL מקומי", { skip: !testUrl && "SESSIONS12_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let svc: typeof import("@/lib/shifts/testing/legacy-shift");
  let s12: typeof import("@/lib/shifts/sessions12");
  let life: typeof import("@/lib/shifts/lifecycle");
  let bill: typeof import("@/lib/shifts/maintenance");
  let views: typeof import("@/lib/shifts/views");
  let conv: typeof import("@/lib/shifts/convert");
  let booking: typeof import("@/lib/booking");
  const ids: Record<string, string> = {};
  let n = 0;
  const key = () => `s12-${Date.now()}-${n++}-abcdefgh`;

  async function wipe() {
    await prisma.auditLog.deleteMany({}).catch(() => undefined);
    await prisma.shiftChangeRequest.deleteMany({});
    await prisma.creditUsage.deleteMany({});
    await prisma.credit.deleteMany({});
    await prisma.shiftCharge.deleteMany({});
    await prisma.shiftOccurrence.deleteMany({});
    await prisma.shift.deleteMany({});
    await prisma.cronRun.deleteMany({});
    await prisma.appointment.deleteMany({});
    await prisma.openingWindow.deleteMany({});
  }

  before(async () => {
    const parsed = new URL(testUrl!);
    if (!["localhost", "127.0.0.1", "::1"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test")) throw new Error("מסד בדיקות מקומי בלבד");
    process.env.DATABASE_URL = testUrl;
    ({ prisma } = (await import("@/lib/prisma")) as { prisma: PrismaClient });
    svc = await import("@/lib/shifts/testing/legacy-shift");
    s12 = await import("@/lib/shifts/sessions12");
    life = await import("@/lib/shifts/lifecycle");
    bill = await import("@/lib/shifts/maintenance");
    views = await import("@/lib/shifts/views");
    conv = await import("@/lib/shifts/convert");
    booking = await import("@/lib/booking");
    await (await import("@/lib/rooms-db")).ensureRooms();
  });

  beforeEach(async () => {
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "s12 " } } });
    const windows = [["MORNING", "בוקר", 7, 11, PRICE], ["NOON", "צהריים", 11, 15, 52500]] as const;
    for (const [i, [id, name, from, to, price]] of windows.entries()) {
      const data = { name, startMinutes: from * 60, endMinutes: to * 60, monthlyPriceAgorot: price, workshopMonthlyPriceAgorot: price * 2, active: true, sortOrder: i + 1 };
      await prisma.shiftWindow.upsert({ where: { id }, update: data, create: { id, ...data } });
    }
    const mk = async (k: string, extra: Record<string, unknown> = {}) => {
      ids[k] = (await prisma.user.create({ data: { name: `s12 ${k}`, email: `s12-${k}@test.local`, gender: "MALE", status: "APPROVED", adultDeclaredAt: new Date(), ...extra } as never })).id;
    };
    await mk("a");
    await mk("b");
    await mk("admin", { role: "ADMIN" });
  });

  after(async () => {
    if (!prisma) return;
    await wipe();
    await prisma.user.deleteMany({ where: { name: { startsWith: "s12 " } } });
    await prisma.$disconnect();
  });

  const create = (over: Partial<Parameters<typeof svc.createLegacyShift>[0]> = {}) =>
    svc.createLegacyShift({ userId: ids.a, roomKey: "ROOM3", windowId: "MORNING", startDate: START, clientKey: key(), createdById: ids.admin, now: NOW, ...over });
  const closeDate = (date: string) => prisma.openingWindow.create({ data: { date, startMinutes: 0, endMinutes: 0, closed: true, note: "חג" } });
  const live = (shiftId: string) => prisma.shiftOccurrence.findMany({ where: { shiftId, status: "SCHEDULED" }, orderBy: { date: "asc" } });
  const charges = (shiftId: string) => prisma.shiftCharge.findMany({ where: { shiftId }, orderBy: { month: "asc" } });

  test("משמרת חדשה: 12 מפגשים, 3 קבוצות של 4, שלושה תשלומים קבועים מראש; חודש עם 5 ימי שני אינו משנה דבר", async () => {
    const res = await create();
    assert.equal(res.status, "ACTIVE");
    const shift = await prisma.shift.findUniqueOrThrow({ where: { id: res.shiftId } });
    assert.equal(shift.sessionModel, "SESSIONS_12");
    const occ = await live(res.shiftId);
    assert.equal(occ.length, 12);
    assert.deepEqual(occ.map((o) => o.sessionNumber), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // מרץ 2027: חמישה ימי שני — הקבוצה השנייה מתחילה ב-15.3 וכוללת 4 מפגשים בלבד
    assert.equal(occ.filter((o) => o.date.startsWith("2027-03")).length, 5);
    const c = await charges(res.shiftId);
    assert.deepEqual(c.map((x) => [x.month, x.dueDate, x.amountAgorot, x.occurrenceCount]), [
      ["S1", START, PRICE, 4],
      ["S2", "2027-03-15", PRICE, 4],
      ["S3", "2027-04-12", PRICE, 4],
    ]);
    assert.equal(shift.endDate, "2027-05-03");
    // כל מפגש הוא הזמנה מאושרת שחוסמת את החדר
    await assert.rejects(booking.createAppointment({ userId: ids.b, roomKey: "ROOM3", startTime: occ[3].startTime, endTime: occ[3].endTime, source: "ADMIN" }));
  });

  test("קפסולה 1+2: מחיר כל קבוצת מפגשים כפול; התנגשות עם קפסולה 1 נחסמת", async () => {
    const res = await create({ roomKey: "ROOM1_2" });
    assert.deepEqual((await charges(res.shiftId)).map((c) => c.amountAgorot), [PRICE * 2, PRICE * 2, PRICE * 2]);
    await assert.rejects(create({ userId: ids.b, roomKey: "ROOM1" }), /התנגשויות|תפוס/);
  });

  test("חג לפני היצירה: המועד נדחה, לא נספר, המשמרת מתארכת בשבוע ומועדי התשלום זזים", async () => {
    await closeDate("2027-03-08");
    const res = await create();
    const occ = await live(res.shiftId);
    assert.equal(occ.length, 12);
    assert.ok(!occ.some((o) => o.date === "2027-03-08"));
    const skipped = await prisma.shiftOccurrence.findMany({ where: { shiftId: res.shiftId, status: "SKIPPED_CLOSED_DAY" } });
    assert.deepEqual(skipped.map((o) => [o.date, o.makeupStatus, o.sessionNumber]), [["2027-03-08", null, null]]);
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: res.shiftId } })).endDate, "2027-05-10");
    assert.deepEqual((await charges(res.shiftId)).map((c) => c.dueDate), [START, "2027-03-22", "2027-04-19"]);
    assert.deepEqual((await charges(res.shiftId)).map((c) => c.amountAgorot), [PRICE, PRICE, PRICE]); // ללא תוספת מחיר
  });

  test("חגים אחרי היצירה (סגירת יום): כל מועד שנדחה מוסיף שבוע בסוף, תשלומים שטרם שולמו נדחים, ושולם נשאר", async () => {
    const res = await create();
    const c0 = await charges(res.shiftId);
    await life.recordManualPayment({ chargeId: c0[0].id, adminId: ids.admin, amountAgorot: PRICE, paidOn: START, confirm: true, now: NOW });
    for (const date of ["2027-03-01", "2027-04-12"]) {
      await closeDate(date);
      await life.applyDayClosure({ date, adminId: ids.admin, now: NOW });
    }
    const occ = await live(res.shiftId);
    assert.equal(occ.length, 12);
    assert.equal(occ.at(-1)!.date, "2027-05-17");
    const c = await charges(res.shiftId);
    assert.equal(c[0].status, "PAID");
    assert.equal(c[0].dueDate, START);
    assert.deepEqual(c.map((x) => x.dueDate), [START, "2027-03-22", "2027-04-26"]);
    assert.equal(await prisma.credit.count({ where: { userId: ids.a } }), 0); // אין זיכוי שעות: הארכה במקום
    // הרצה חוזרת של אותה סגירה אינה מאריכה שוב
    await life.applyDayClosure({ date: "2027-03-01", adminId: ids.admin, now: NOW });
    assert.equal((await live(res.shiftId)).length, 12);
  });

  test("היעדרות לקוח = מפגש שנוצל; היעדרות מוצדקת (חריג מנהל) ומפגש חלופי; ביטול ע\"י הקפסולה; התנגשות במפגש החלופי נחסמת", async () => {
    const res = await create();
    const occ = await live(res.shiftId);
    const afterFirst = new Date(occ[1].endTime.getTime() + HOUR);
    await s12.recordSessionAttendance({ occurrenceId: occ[0].id, adminId: ids.admin, attendance: "ABSENT", now: afterFirst });
    await assert.rejects(s12.recordSessionAttendance({ occurrenceId: occ[1].id, adminId: ids.admin, attendance: "ABSENT_EXCUSED", now: afterFirst }), /סיבה/);
    await s12.recordSessionAttendance({ occurrenceId: occ[1].id, adminId: ids.admin, attendance: "ABSENT_EXCUSED", note: "אשפוז", now: afterFirst });
    assert.equal((await live(res.shiftId)).length, 11);
    await assert.rejects(s12.recordSessionAttendance({ occurrenceId: occ[0].id, adminId: ids.b, attendance: "ABSENT", now: afterFirst }), /מנהל/);

    // ביטול ע"י הקפסולה
    await s12.cancelSessionByCapsule({ occurrenceId: occ[5].id, adminId: ids.admin, reason: "תקלת חשמל" });
    assert.equal((await live(res.shiftId)).length, 10);

    let shift = await prisma.shift.findUniqueOrThrow({ where: { id: res.shiftId }, include: { room: true, occurrences: true, charges: true, requests: true } });
    let v = views.toShiftView(shift, afterFirst).sessions!;
    assert.equal(v.used, 1); // מפגש 1 (היעדרות) נוצל; המוצדק לא
    assert.equal(v.replacementsOwed, 2);

    // מפגש חלופי: חדר תפוס נדחה; חדר פנוי מתואם ונספר
    const slotStart = new Date("2027-03-03T06:00:00Z"); // יום רביעי
    const slotEnd = new Date(slotStart.getTime() + 4 * HOUR);
    await booking.createAppointment({ userId: ids.b, roomKey: "ROOM4", startTime: slotStart, endTime: slotEnd, source: "ADMIN" });
    await assert.rejects(s12.scheduleReplacementSession({ occurrenceId: occ[1].id, adminId: ids.admin, roomKey: "ROOM4", startTime: slotStart, endTime: slotEnd }), /תפוס/);
    await s12.scheduleReplacementSession({ occurrenceId: occ[1].id, adminId: ids.admin, roomKey: "ROOM3", startTime: slotStart, endTime: slotEnd });
    await assert.rejects(s12.scheduleReplacementSession({ occurrenceId: occ[1].id, adminId: ids.admin, roomKey: "ROOM3", startTime: new Date("2027-03-04T06:00:00Z"), endTime: new Date("2027-03-04T10:00:00Z") }), /אין מפגש חלופי/);
    assert.equal((await live(res.shiftId)).length, 11);
    shift = await prisma.shift.findUniqueOrThrow({ where: { id: res.shiftId }, include: { room: true, occurrences: true, charges: true, requests: true } });
    v = views.toShiftView(shift, afterFirst).sessions!;
    assert.equal(v.replacementsOwed, 1);
    assert.equal(v.total, 12);
  });

  test("תשלומים מההסדר הקודם: תשלום שמועדו עבר אינו נכנס לחסד ואינו משעה; המשמרת מסתיימת בתום התקופה והיתרה נשארת פתוחה", async () => {
    const res = await create();
    const c = await charges(res.shiftId);
    await life.recordManualPayment({ chargeId: c[0].id, adminId: ids.admin, amountAgorot: PRICE, paidOn: START, confirm: true, now: NOW });
    await bill.runShiftMaintenance({ trigger: "test", now: new Date("2027-04-01T05:00:00Z") });
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: res.shiftId } })).status, "ACTIVE");
    await bill.runShiftMaintenance({ trigger: "test", now: new Date("2027-06-01T05:00:00Z") });
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: res.shiftId } })).status, "ENDED");
    assert.deepEqual((await charges(res.shiftId)).map((x) => [x.status, x.graceUntil]), [["PAID", null], ["PENDING", null], ["PENDING", null]]);
  });

  test("תצוגה ללקוח/מנהל: סך, נוצלו, נותרו, מועדים קרובים, דחיות, סיום מעודכן, סטטוס קבוצות", async () => {
    await closeDate("2027-03-08");
    const res = await create();
    const my = await views.getMyShifts({ userId: ids.a, now: new Date("2027-02-23T12:00:00Z") });
    const v = my.shifts.find((s) => s.id === res.shiftId)!.sessions!;
    assert.equal(v.total, 12);
    assert.equal(v.used, 2);
    assert.equal(v.remaining, 10);
    assert.equal(v.endDate, "2027-05-10");
    assert.deepEqual(v.postponed.map((p) => p.date), ["2027-03-08"]);
    assert.deepEqual(v.groups.map((g) => g.status), ["PENDING", "PENDING", "PENDING"]);
    assert.equal(v.upcoming[0].date, "2027-03-01");
  });

  test("חידוש: רק באישור מפורש, מהשבוע שאחרי הסיום, תקופה חדשה של 12 מפגשים", async () => {
    const res = await create();
    await assert.rejects(svc.renewLegacyShift({ shiftId: res.shiftId, adminId: ids.admin, clientKey: key(), confirm: false, now: NOW }), /אישור מפורש/);
    const renewed = await svc.renewLegacyShift({ shiftId: res.shiftId, adminId: ids.admin, clientKey: key(), confirm: true, now: new Date("2027-04-20T05:00:00Z") });
    const next = await prisma.shift.findUniqueOrThrow({ where: { id: renewed.shiftId } });
    assert.equal(next.startDate, "2027-05-10");
    assert.equal(next.renewedFromShiftId, res.shiftId);
    assert.equal((await live(renewed.shiftId)).length, 12);
  });

  test("המרת משמרות קיימות: dry-run בלי כתיבה; המרה חד-משמעית שומרת תשלום ששולם ומשייכת לקבוצה; חריגים לבדיקה ידנית; אידמפוטנטי", async () => {
    // משמרת ישנה רגילה: 13 מפגשים (שלושה חודשים) -> לבדיקה ידנית (המרה הייתה גורעת מפגש)
    const thirteen = await create({ legacyModel: true });
    // משמרת ישנה עם 12 מפגשים זכאים (מפגש אחד בוטל בעבר) ותשלום ראשון ששולם -> המרה אוטומטית
    const twelve = await create({ legacyModel: true, userId: ids.b, roomKey: "ROOM4" });
    const lastOcc = (await live(twelve.shiftId)).at(-1)!;
    await prisma.shiftOccurrence.update({ where: { id: lastOcc.id }, data: { status: "CANCELLED", statusNote: "test" } });
    await prisma.appointment.update({ where: { id: lastOcc.appointmentId! }, data: { status: "CANCELLED" } });
    const tc = await charges(twelve.shiftId);
    await life.recordManualPayment({ chargeId: tc[0].id, adminId: ids.admin, amountAgorot: PRICE, paidOn: START, confirm: true, now: NOW });
    // משמרת ישנה עם 11 מפגשים -> המרה עם השלמה בסוף התקופה
    const eleven = await create({ legacyModel: true, roomKey: "WORKSHOP" });
    for (const o of (await live(eleven.shiftId)).slice(-2)) {
      await prisma.shiftOccurrence.update({ where: { id: o.id }, data: { status: "CANCELLED" } });
      await prisma.appointment.update({ where: { id: o.appointmentId! }, data: { status: "CANCELLED" } });
    }

    const beforeCounts = { occ: await prisma.shiftOccurrence.count(), charges: await prisma.shiftCharge.count(), appts: await prisma.appointment.count() };
    const dry = await conv.convertLegacyShifts({ now: NOW });
    assert.deepEqual(conv.conversionSummary(dry), { total: 3, convert: 2, manualReview: 1, skip: 0 });
    assert.ok(dry.find((r) => r.shiftId === thirteen.shiftId)!.reasons.some((x) => x.startsWith("more_than_12")));
    const dryEleven = dry.find((r) => r.shiftId === eleven.shiftId)!;
    assert.equal(dryEleven.after!.extensionDates.length, 1);
    // dry-run לא כתב דבר
    assert.deepEqual({ occ: await prisma.shiftOccurrence.count(), charges: await prisma.shiftCharge.count(), appts: await prisma.appointment.count() }, beforeCounts);
    assert.equal((await prisma.shift.findUniqueOrThrow({ where: { id: twelve.shiftId } })).sessionModel, "MONTHS_3");

    await conv.convertLegacyShifts({ apply: true, adminId: ids.admin, now: NOW });
    const t = await prisma.shift.findUniqueOrThrow({ where: { id: twelve.shiftId } });
    assert.equal(t.sessionModel, "SESSIONS_12");
    const tcAfter = await charges(twelve.shiftId);
    assert.deepEqual(tcAfter.map((c) => [c.month, c.status, c.amountAgorot]), [["S1", "PAID", PRICE], ["S2", "PENDING", PRICE], ["S3", "PENDING", PRICE]]);
    assert.equal(tcAfter[0].id, tc[0].id); // אותו חיוב ששולם — לא נוצר חיוב חדש
    assert.deepEqual((await live(twelve.shiftId)).map((o) => o.sessionNumber), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    assert.equal(tcAfter[1].dueDate, (await live(twelve.shiftId))[4].date);
    assert.equal((await live(eleven.shiftId)).length, 12);
    const th = await prisma.shift.findUniqueOrThrow({ where: { id: thirteen.shiftId } });
    assert.equal(th.sessionModel, "MONTHS_3");
    assert.match(th.conversionNote ?? "", /MANUAL_REVIEW/);
    assert.equal((await live(thirteen.shiftId)).length, 13); // לא שונה דבר

    // אידמפוטנטי: הרצה חוזרת אינה משנה משמרות שהומרו ואינה יוצרת חיובים
    const chargesBefore = await prisma.shiftCharge.count();
    const again = await conv.convertLegacyShifts({ apply: true, adminId: ids.admin, now: NOW });
    assert.equal(again.filter((r) => r.outcome === "SKIP").length, 2);
    assert.equal(await prisma.shiftCharge.count(), chargesBefore);
  });

  test("המרה: משמרת ישנה עם זכויות לשעה חלופית או תשלום במצב לא ידוע מסומנת לבדיקה ידנית בלי שינוי", async () => {
    await closeDate("2027-03-08");
    const withMakeup = await create({ legacyModel: true });
    const unknown = await create({ legacyModel: true, userId: ids.b, roomKey: "ROOM4" });
    await prisma.shiftCharge.updateMany({ where: { shiftId: unknown.shiftId, month: "2027-03" }, data: { status: "UNKNOWN" } });
    const dry = await conv.convertLegacyShifts({ now: NOW });
    assert.ok(dry.find((r) => r.shiftId === withMakeup.shiftId)!.reasons.includes("open_or_used_makeup_rights"));
    assert.ok(dry.find((r) => r.shiftId === unknown.shiftId)!.reasons.includes("charge_status_unknown"));
  });

  test("שינוי חדר/משמרת באישור מנהל: אותו מספר מפגשים עתידיים מועבר בבדיקת זמינות; מעבר משמרת מתמחר תשלומים שטרם שולמו בלבד", async () => {
    const { MockPaymentProvider } = await import("@/lib/payments/testing/mock-provider");
    const { PrismaMockStore } = await import("@/lib/payments/mock-store");
    const provider = new MockPaymentProvider("s12-secret-0123456789abcdef", new PrismaMockStore(prisma));
    const res = await create();
    const c0 = await charges(res.shiftId);
    await life.recordManualPayment({ chargeId: c0[0].id, adminId: ids.admin, amountAgorot: PRICE, paidOn: START, confirm: true, now: NOW });
    const req = await life.createShiftRequest({ userId: ids.a, shiftId: res.shiftId, kind: "CHANGE", proposed: { roomKey: "ROOM4", windowId: "NOON" } });
    const out = await life.decideShiftRequest({ requestId: req.id, adminId: ids.admin, decision: "APPROVE", effectiveFrom: "2027-03-15", provider, now: NOW });
    assert.equal(out.status, "APPROVED");
    const occ = await prisma.shiftOccurrence.findMany({ where: { shiftId: res.shiftId, status: "SCHEDULED" }, orderBy: { date: "asc" }, include: { appointment: { include: { room: true } } } });
    assert.equal(occ.length, 12);
    assert.ok(occ.filter((o) => o.date >= "2027-03-15").every((o) => o.appointment!.room.key === "ROOM4"));
    assert.ok(occ.filter((o) => o.date < "2027-03-15").every((o) => o.appointment!.room.key === "ROOM3"));
    assert.deepEqual((await charges(res.shiftId)).map((c) => [c.status, c.amountAgorot]), [["PAID", PRICE], ["PENDING", 52500], ["PENDING", 52500]]);
    assert.equal((await charges(res.shiftId))[1].dueDate, "2027-03-15");
  });
});
