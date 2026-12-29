import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

/**
 * יומן השיחות מול PostgreSQL מקומי ייעודי (CALLS_TEST_DATABASE_URL, מסד *_test בלבד): קליטה ללא כפילויות, שיוך
 * משתמשים, סטטוס טיפול, סינון, והרשאות דרך נתיבי השרת. דורש --experimental-test-module-mocks.
 */
const testUrl = process.env.CALLS_TEST_DATABASE_URL;

describe("יומן שיחות: מול PostgreSQL מקומי", { skip: !testUrl && "CALLS_TEST_DATABASE_URL לא מוגדר" }, () => {
  let session: { user: { id: string; name: string } } | null = null;
  let prisma: PrismaClient;
  let lib: typeof import("@/lib/calls/ingest");
  let query: typeof import("@/lib/calls/query");
  const ids: Record<string, string> = {};

  const at = (sec: number) => new Date(Date.UTC(2026, 11, 28, 10, 0, sec));
  const call = (id: string, phone: string | null, events: import("@/lib/calls/summary").CallEventInput[]) =>
    lib.ingestCall(prisma, { provider: "yemot", providerCallId: id, callerPhone: phone, dialedNumber: "0773000000", events });
  const start = (sec = 0) => ({ source: "ivr", type: "CALL_START" as const, occurredAt: at(sec), key: "once" });
  const hangup = (sec: number, data = {}) => ({ source: "ivr", type: "HANGUP" as const, occurredAt: at(sec), key: "once", data });
  const missed = (id: string, phone: string) => call(id, phone, [start(), { source: "y", type: "QUEUE_ENTER", occurredAt: at(2) }, hangup(20, { complete: true })]);
  const filters = (p: Record<string, string> = {}) => query.parseCallFilters(new URLSearchParams(p));

  before(async () => {
    assert.ok(new URL(testUrl!).pathname.endsWith("_test"), "מסד בדיקות בלבד");
    process.env.DATABASE_URL = testUrl;
    mock.module("@/auth", { namedExports: { auth: async () => session } });
    ({ prisma } = await import("@/lib/prisma"));
    lib = await import("@/lib/calls/ingest");
    query = await import("@/lib/calls/query");
  });

  beforeEach(async () => {
    await prisma.callLog.deleteMany({});
    await prisma.user.deleteMany({});
    const user = (key: string, data: object) => prisma.user.create({ data: { name: key, ...data } }).then((u) => void (ids[key] = u.id));
    await user("admin", { role: "ADMIN", status: "APPROVED" });
    await user("client", { phone: "050-1111111", status: "APPROVED" });
    await user("twinA", { phone: "0502222222" });
    await user("twinB", { phone: "+972502222222" });
    session = null;
  });

  after(async () => {
    await prisma?.$disconnect();
  });

  test("אותה שיחה פעמיים ובמקביל: שורה אחת, אירוע אחד מכל סוג", async () => {
    await Promise.all(Array.from({ length: 8 }, (_, i) => call("a", "0501111111", i % 2 ? [start()] : [hangup(30)])));
    await call("a", "0501111111", [start(), hangup(30)]);
    assert.equal(await prisma.callLog.count(), 1);
    assert.equal(await prisma.callEvent.count(), 2);
    const row = await prisma.callLog.findFirstOrThrow();
    assert.equal(row.durationSec, 30);
    assert.equal(row.outcome, "UNKNOWN");
  });

  test("שיחות חוזרות ומקבילות מאותו מספר הן רשומות נפרדות", async () => {
    await Promise.all(["a", "b", "c"].map((id) => call(id, "0501111111", [start(), hangup(5)])));
    assert.equal(await prisma.callLog.count({ where: { userId: ids.client } }), 3);
  });

  test("שיוך: רשום, לא רשום, דו-משמעי וחסוי", async () => {
    await call("a", "972501111111", [start()]);
    await call("b", "0503333333", [start()]);
    await call("c", "0502222222", [start()]);
    await call("d", "AnonymousPhone", [start()]);
    const rows = await prisma.callLog.findMany({ orderBy: { providerCallId: "asc" } });
    assert.deepEqual(rows.map((r) => r.userMatch), ["MATCHED", "UNREGISTERED", "AMBIGUOUS", "NO_NUMBER"]);
    assert.deepEqual(rows.map((r) => r.userId), [ids.client, null, null, null]);
    assert.equal(rows[3].callerPhone, null);
  });

  test("לקוח שנרשם אחרי שהתקשר: השיחה משויכת אליו", async () => {
    await call("a", "0504444444", [start()]);
    const later = await prisma.user.create({ data: { name: "חדש", phone: "0504444444" } });
    await lib.relinkUser(prisma, later.id);
    assert.equal((await prisma.callLog.findFirstOrThrow()).userId, later.id);
  });

  test("השלמת אירוע באיחור מעדכנת את אותה רשומה", async () => {
    await call("a", "0501111111", [start()]);
    assert.equal((await prisma.callLog.findFirstOrThrow()).outcome, "ACTIVE");
    await call("a", null, [{ source: "y", type: "AGENT_ANSWER", occurredAt: at(10), data: { agentName: "רחל" } }, hangup(60)]);
    const row = await prisma.callLog.findFirstOrThrow();
    assert.deepEqual([row.outcome, row.agentName, row.callerPhone], ["ANSWERED", "רחל", "0501111111"]);
  });

  test("טיפול ידני נשמר בהיסטוריה ולא נדרס בסנכרון חוזר", async () => {
    const id = await missed("a", "0501111111");
    assert.equal((await prisma.callLog.findUniqueOrThrow({ where: { id } })).handling, "PENDING");
    await query.setHandling(prisma, id, "IN_PROGRESS", { id: ids.admin, name: "מנהל" });
    await query.setHandling(prisma, id, "DONE", { id: ids.admin, name: "מנהל" });
    await missed("a", "0501111111");
    const row = await prisma.callLog.findUniqueOrThrow({ where: { id }, include: { notes: { orderBy: { createdAt: "asc" } } } });
    assert.equal(row.handling, "DONE");
    assert.deepEqual(row.notes.map((n) => [n.fromStatus, n.toStatus]), [["PENDING", "IN_PROGRESS"], ["IN_PROGRESS", "DONE"]]);
  });

  test("חיפוש, לשוניות, תאריכים, כרטיסי סיכום ו-CSV", async () => {
    await missed("a", "0501111111");
    await call("b", "0503333333", [start(), hangup(9, { complete: true })]);
    assert.equal((await query.listCalls(prisma, filters({ q: "clie" }), 1)).total, 1);
    assert.equal((await query.listCalls(prisma, filters({ q: "050-333" }), 1)).total, 1);
    assert.equal((await query.listCalls(prisma, filters({ tab: "missed" }), 1)).total, 1);
    assert.equal((await query.listCalls(prisma, filters({ tab: "self" }), 1)).total, 1);
    assert.equal((await query.listCalls(prisma, filters({ from: "2026-12-29" }), 1)).total, 0);
    assert.deepEqual((await query.listCalls(prisma, filters(), 1)).stats, { total: 2, answered: 0, self: 1, pending: 1 });
    const csv = await query.callsCsv(prisma, filters({ tab: "missed" }));
    assert.equal(csv.split("\r\n").length, 2);
    assert.match(csv, /0501111111/);
  });

  test("כל נתיבי היומן: אנונימי ולקוח נדחים, ופעולות כתיבה דורשות אותו מקור", async () => {
    const id = await missed("a", "0501111111");
    const routes = {
      list: (await import("@/app/api/admin/calls/route")).GET,
      csv: (await import("@/app/api/admin/calls/export/route")).GET,
      count: (await import("@/app/api/admin/calls/pending-count/route")).GET,
      one: await import("@/app/api/admin/calls/[id]/route"),
      note: (await import("@/app/api/admin/calls/[id]/notes/route")).POST,
    };
    const ctx = { params: Promise.resolve({ id }) };
    const req = (body?: object, site = "same-origin") =>
      new Request("http://localhost/api/admin/calls", body ? { method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": site }, body: JSON.stringify(body) } : undefined);
    const all = async (s: typeof session) => {
      session = s;
      return [
        (await routes.list(req())).status,
        (await routes.csv(req())).status,
        (await routes.count()).status,
        (await routes.one.GET(req(), ctx)).status,
        (await routes.one.PATCH(req({ handling: "DONE" }), ctx)).status,
        (await routes.note(req({ text: "x" }), ctx)).status,
      ];
    };
    assert.deepEqual(await all(null), [403, 403, 403, 403, 403, 403]);
    assert.deepEqual(await all({ user: { id: ids.client, name: "client" } }), [403, 403, 403, 403, 403, 403]);
    assert.equal(await prisma.callNote.count(), 0);
    session = { user: { id: ids.admin, name: "admin" } };
    assert.equal((await routes.one.PATCH(req({ handling: "DONE" }, "cross-site"), ctx)).status, 403);
    assert.deepEqual(await all(session), [200, 200, 200, 200, 200, 200]);

    // סנכרון ידני והקלטה: אותה אכיפה. בבדיקה אין מפתח ימות, ולכן מנהל מקבל 503
    delete process.env.YEMOT_CALLLOG_API_KEY;
    const sync = (await import("@/app/api/admin/calls/sync/route")).POST;
    const recording = (await import("@/app/api/admin/calls/[id]/recording/route")).GET;
    for (const [who, expected] of [[null, [403, 403]], [{ user: { id: ids.client, name: "client" } }, [403, 403]], [session, [503, 404]]] as const) {
      session = who;
      assert.deepEqual([(await sync(req({}))).status, (await recording(req(), ctx)).status], expected);
    }
    assert.equal((await sync(req({}, "cross-site"))).status, 403);
  });

  test("תיעוד ה-IVR: תקלה במסד לא נזרקת החוצה", async () => {
    const { createIvrCallRecorder } = await import("@/lib/calls/ivr-recorder");
    const record = createIvrCallRecorder(prisma);
    void record({ type: "start", callId: "live", phone: "0501111111" });
    await record({ type: "hangup", callId: "live", phone: "0501111111" });
    assert.equal(await prisma.callEvent.count(), 2);
    const broken = createIvrCallRecorder({ callLog: { createMany: async () => Promise.reject(new Error("down")) } } as unknown as PrismaClient);
    await broken({ type: "start", callId: "x" });
  });

  test("הודעה ששויכה לשיחה הלא נכונה עוברת, וניתוק מאמצע השיחה מוחלף", async () => {
    const voicemail = { source: "yemot", type: "VOICEMAIL" as const, occurredAt: at(60), key: "L1.wav", data: { recordingRef: "99/inquiries/L1.wav" } };
    const end = (sec: number) => ({ source: "yemot", type: "HANGUP" as const, occurredAt: at(sec), key: `end:${sec}`, data: { complete: true } });
    const first = await call("first", "0501111111", [start(), end(10)]);
    await call("first", "0501111111", [start(), end(30), voicemail]);
    assert.equal(await prisma.callEvent.count({ where: { callId: first, type: "HANGUP" } }), 1);
    assert.equal((await prisma.callLog.findUniqueOrThrow({ where: { id: first } })).outcome, "VOICEMAIL");

    const second = await call("second", "0501111111", [start(40), end(70), voicemail]);
    await lib.detachMovedEvents(prisma, "yemot", [{ providerCallId: "second", dedupeKey: "yemot:VOICEMAIL:L1.wav" }]);
    const [a, b] = await Promise.all([first, second].map((id) => prisma.callLog.findUniqueOrThrow({ where: { id } })));
    assert.deepEqual([a.outcome, a.handling, a.recordingRef], ["SELF_SERVICE", "NONE", null]);
    assert.deepEqual([b.outcome, b.handling, b.recordingRef], ["VOICEMAIL", "PENDING", "99/inquiries/L1.wav"]);
  });

  test("סנכרון ימות: כשל והתאוששות, ייבוא חוזר בלי כפילויות, ומיזוג עם אירועי שרת המענה", async () => {
    const { syncYemotCalls, readSyncState } = await import("@/lib/calls/yemot/sync");
    await prisma.systemSetting.deleteMany({ where: { key: "callLogSync" } });
    const visit = { CallId: "y1", Phone: "0501111111", IncomingDID: "0831111111", Folder: "1", EnterDate: "28/12/2026", EnterTime: "12:00:00", ExitTime: "12:00:30" };
    const routing = [{ Folder: "1", Phone: "0509999999", Date: "01/12/2026", Time: "10:00:00", DialStatus: "CANCEL" }];
    let down = true;
    const reports: string[] = [];
    const client = {
      listFiles: async (path: string) => {
        if (down) throw new Error("down");
        return path === "/Log" ? [{ name: "LogFolderEnterExit-2026-11.ymgr" }, { name: "LogFolderEnterExit-2026-12.ymgr" }] : [];
      },
      report: async (path: string) => {
        reports.push(path);
        return path.includes("Routing") ? routing : path.includes("2026-12") ? [visit] : [];
      },
      download: async () => new ArrayBuffer(0),
    };
    const sync = () => syncYemotCalls(prisma, client, new Date("2026-12-28T12:00:00Z"))!;
    mock.method(console, "error", () => {});
    assert.equal((await sync()).ok, false);
    assert.equal(await prisma.callLog.count(), 0);

    // שרת המענה קלט את השיחה לפני הסנכרון
    await lib.ingestCall(prisma, { provider: "yemot", providerCallId: "y1", callerPhone: "0501111111", events: [{ source: "ivr", type: "CALL_START", occurredAt: new Date("2026-12-28T10:00:01Z"), key: "once" }] });

    down = false;
    const first = await sync();
    assert.equal(first.changed, 1);
    assert.ok(first.fullDoneAt && reports.some((r) => r.includes("2026-11")), "הסנכרון הראשון מייבא את כל ההיסטוריה");
    let row = await prisma.callLog.findFirstOrThrow();
    assert.equal(row.outcome, "UNKNOWN", "שורת הניתוב טרם הגיעה");

    // שורת הניתוב הגיעה באיחור: אותה שיחה מתעדכנת
    routing.push({ Folder: "1", Phone: "0501111111", Date: "28/12/2026", Time: "12:00:30", DialStatus: "NOANSWER" });
    reports.length = 0;
    assert.equal((await sync()).changed, 1);
    assert.ok(!reports.some((r) => r.includes("2026-11")), "סנכרון שוטף קורא את החודש הנוכחי בלבד");
    assert.equal((await sync()).changed, 0);
    assert.equal(await prisma.callLog.count(), 1);
    row = await prisma.callLog.findFirstOrThrow();
    assert.equal(row.outcome, "NO_ANSWER");
    assert.equal(row.handling, "PENDING");
    assert.equal(row.userId, ids.client);
    assert.equal((await readSyncState(prisma))?.ok, true);

    // הודעה: רק מפנייה שאושרה, עם המספר לחזרה והקלטת השם. המספר בחשבון הלקוח לא משתנה
    await prisma.lineInquiry.deleteMany({});
    await prisma.lineInquiry.create({
      data: { reference: "L1", kind: "MESSAGE", callerPhone: "0501111111", callbackPhone: "0524444444", recordingPath: "/99/inquiries/L1.wav", nameRecordingPath: "/99/inquiries/nameL2.wav", callId: "y1" },
    });
    await sync();
    row = await prisma.callLog.findFirstOrThrow();
    assert.deepEqual([row.outcome, row.handling, row.recordingRef, row.userId], ["VOICEMAIL", "PENDING", "99/inquiries/L1.wav", ids.client]);
    const event = await prisma.callEvent.findFirstOrThrow({ where: { callId: row.id, type: "VOICEMAIL" } });
    assert.deepEqual(event.data, { recordingRef: "99/inquiries/L1.wav", nameRecordingRef: "99/inquiries/nameL2.wav", callbackPhone: "0524444444" });
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: ids.client } })).phone, "050-1111111");
    assert.equal((await sync()).changed, 0);

    // מקטע שנקלט בעבר כשיחה נפרדת ואוחד: הכפילות נמחקת
    await lib.ingestCall(prisma, { provider: "yemot", providerCallId: "y2", callerPhone: "0501111111", events: [start()] });
    client.report = async (path: string) => (path.includes("Routing") ? routing : path.includes("2026-12") ? [visit, { ...visit, CallId: "y2", Folder: "1/2", EnterTime: "12:00:30", ExitTime: "12:00:40" }] : []);
    await sync();
    assert.deepEqual((await prisma.callLog.findMany()).map((c) => c.providerCallId), ["y1"]);
  });
});
