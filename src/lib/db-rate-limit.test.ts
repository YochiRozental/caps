import { test } from "node:test";
import assert from "node:assert/strict";
import { consumeWindowedQuota } from "@/lib/db-rate-limit";
import { clientIp } from "@/lib/client-ip";
import { isSessionRevoked } from "@/lib/session-version";

type Row = { scope: string; subject: string; failedCount: number; windowStart: Date | null };

function fakeDb() {
  const rows = new Map<string, Row>();
  const tx = {
    pinThrottle: {
      createMany: async ({ data }: { data: { scope: string; subject: string }[] }) => {
        for (const d of data) if (!rows.has(`${d.scope}|${d.subject}`)) rows.set(`${d.scope}|${d.subject}`, { ...d, failedCount: 0, windowStart: null });
      },
      findUniqueOrThrow: async ({ where }: { where: { scope_subject: { scope: string; subject: string } } }) => rows.get(`${where.scope_subject.scope}|${where.scope_subject.subject}`)!,
      update: async ({ where, data }: { where: { scope_subject: { scope: string; subject: string } }; data: Partial<Row> }) => {
        Object.assign(rows.get(`${where.scope_subject.scope}|${where.scope_subject.subject}`)!, data);
      },
    },
    $queryRaw: async () => [],
  };
  return { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) } as never;
}

const T0 = new Date("2026-12-03T10:00:00Z");
const HOUR = 60 * 60_000;

test("מגבלת חלון קבוע: מותר עד התקרה, נדחה אחריה (ולא נספר), וחוזר אחרי תום החלון", async () => {
  const db = fakeDb();
  const q = (now: Date, subject = "a") => consumeWindowedQuota(db, { scope: "RESET_IP", subject, max: 3, windowMs: HOUR, now });
  assert.deepEqual([await q(T0), await q(T0), await q(T0), await q(T0), await q(T0)], [true, true, true, false, false]);
  assert.equal(await q(new Date(T0.getTime() + HOUR - 1)), false);
  assert.equal(await q(new Date(T0.getTime() + HOUR)), true, "בתום החלון המונה מתאפס (בלי חסימה מצטברת)");
  assert.equal(await q(T0, "b"), true, "מפתחות שונים אינם חולקים מונה");
});

test("כתובת הלקוח: מעדיפים כותרות Cloudflare על פני X-Forwarded-For הניתן לזיוף", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(clientIp(h({ "cf-connecting-ip": "1.1.1.1", "x-forwarded-for": "9.9.9.9, 2.2.2.2" })), "1.1.1.1");
  assert.equal(clientIp(h({ "true-client-ip": "3.3.3.3", "x-forwarded-for": "9.9.9.9" })), "3.3.3.3");
  // נפילה לאחור: הערך הימני (שהוסף ע"י הפרוקסי), לא השמאלי שהלקוח יכול לזייף
  assert.equal(clientIp(h({ "x-forwarded-for": "9.9.9.9, 2.2.2.2" })), "2.2.2.2");
  assert.equal(clientIp(h({ "cf-connecting-ip": "not-an-ip", "x-forwarded-for": "1.1.1.1" })), "1.1.1.1");
  assert.equal(clientIp(h({ "cf-connecting-ip": "evil\"; DROP", "x-forwarded-for": "garbage" })), "unknown");
  assert.equal(clientIp(h({})), "unknown");
});

test("ביטול Session: גרסה שונה או משתמש שנמחק = מבוטל; טוקן ישן בלי גרסה = 0; תקלת מסד = לא מבוטל", async () => {
  const dbWith = (v: number | null) => ({ user: { findUnique: async () => (v === null ? null : { sessionVersion: v }) } }) as never;
  assert.equal(await isSessionRevoked(dbWith(1), "u", 0), true);
  assert.equal(await isSessionRevoked(dbWith(1), "u", 1), false);
  assert.equal(await isSessionRevoked(dbWith(0), "u", undefined), false, "טוקן שהונפק לפני הפריסה ממשיך לעבוד");
  assert.equal(await isSessionRevoked(dbWith(null), "u", 0), true);
  assert.equal(await isSessionRevoked({ user: { findUnique: async () => { throw new Error("down"); } } } as never, "u", 0), false);
});
