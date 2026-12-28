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
});
