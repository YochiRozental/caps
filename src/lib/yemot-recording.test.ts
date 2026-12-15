import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { recordingDownloadPath } from "@/lib/yemot-recording";

/** הורדת הקלטות לנגן: מנהלים בלבד, רק קובצי הקלטה תחת /99/inquiries, והטוקן נשאר בשרת. בלי רשת ובלי מסד */

let admin: { role: string; status: string } | null;
let recordingPath: string | null;
const calls: { url: string; body: string }[] = [];
let upstream: () => Response;

mock.module("@/auth", { namedExports: { auth: async () => (admin ? { user: { id: "a1" } } : null) } });
mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      user: { findUnique: async () => admin },
      lineInquiry: { findUnique: async () => (recordingPath === null ? null : { recordingPath }) },
    },
  },
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  admin = { role: "ADMIN", status: "APPROVED" };
  recordingPath = "/99/inquiries/nameL81EF7913.wav";
  calls.length = 0;
  process.env.YEMOT_DOWNLOAD_API_KEY = "secret-download-key";
  upstream = () => new Response(new Uint8Array([82, 73, 70, 70]), { headers: { "content-type": "audio/x-wav" } });
  globalThis.fetch = (async (url: string, init: { body: URLSearchParams }) => {
    calls.push({ url: String(url), body: init.body.toString() });
    return upstream();
  }) as typeof fetch;
});
test.after(() => {
  globalThis.fetch = realFetch;
});

async function get(id = "i1") {
  const { GET } = await import("@/app/api/admin/inquiries/[id]/recording/route");
  return GET(new Request(`http://localhost/api/admin/inquiries/${id}/recording`), { params: Promise.resolve({ id }) });
}

test("רק קובץ הקלטה תחת /99/inquiries נחשב לנתיב להורדה", () => {
  assert.equal(recordingDownloadPath("/99/inquiries/nameL81EF7913.wav"), "ivr2:/99/inquiries/nameL81EF7913.wav");
  for (const bad of [null, undefined, "", "/99/inquiries/../../Log/LogApi.ymgr", "/99/inquiries/a.b.wav", "/99/inquiries/name-1.wav", "/99/inquiries/x/y.wav", "/1/002.wav", "ivr2:/99/inquiries/x.wav", "/99/inquiries/x.mp3", "/99/inquiries/.wav", "//99/inquiries/x.wav", "/99/inquiries/x.wav?x=1"]) {
    assert.equal(recordingDownloadPath(bad), null, String(bad));
  }
});

test("מנהל מקבל את ההקלטה, והטוקן נשלח רק לימות ולא חוזר ללקוח", async () => {
  const res = await get();
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "audio/wav");
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, "https://www.call2all.co.il/ym/api/DownloadFile");
  assert.match(calls[0]?.body ?? "", /path=ivr2%3A%2F99%2Finquiries%2FnameL81EF7913\.wav/);
  assert.ok(![...res.headers.values()].some((value) => value.includes("secret-download-key")));
});

test("מי שאינו מנהל, אנונימי או חסום לא מקבל הקלטה ולא נשלחת בקשה לימות", async () => {
  for (const who of [null, { role: "CLIENT", status: "APPROVED" }, { role: "ADMIN", status: "BLOCKED" }]) {
    admin = who;
    const res = await get();
    assert.ok([401, 403].includes(res.status), String(res.status));
  }
  assert.equal(calls.length, 0);
});

test("נתיב שאינו הקלטה במסד לא מורד, ופנייה לא קיימת או בלי מפתח מחזירות 404", async () => {
  for (const path of ["/99/inquiries/../../Log/LogApi.ymgr", "/90/001.wav", "/etc/passwd", null]) {
    recordingPath = path;
    assert.equal((await get()).status, 404, String(path));
  }
  recordingPath = null;
  assert.equal((await get("missing")).status, 404);
  recordingPath = "/99/inquiries/nameL81EF7913.wav";
  delete process.env.YEMOT_DOWNLOAD_API_KEY;
  assert.equal((await get()).status, 404);
  process.env.YEMOT_API_TOKEN = "broad-call-token";
  assert.equal((await get()).status, 404, "הטוקן הרחב של שיחות האישור לא משמש להורדה");
  delete process.env.YEMOT_API_TOKEN;
  assert.equal(calls.length, 0);
});

test("תשובת שגיאה מימות (JSON) או קובץ גדול מדי לא מוגשים כקובץ שמע", async () => {
  upstream = () => new Response(JSON.stringify({ responseStatus: "EXCEPTION" }), { headers: { "content-type": "application/json" } });
  assert.equal((await get()).status, 404);
  upstream = () => new Response(new Uint8Array([1]), { headers: { "content-type": "audio/x-wav", "content-length": String(50 * 1024 * 1024) } });
  assert.equal((await get()).status, 404);
});
