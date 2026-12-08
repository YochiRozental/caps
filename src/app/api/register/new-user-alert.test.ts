import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "@/lib/prisma";

let codeValid = true;
mock.module("@/lib/email-verification", {
  namedExports: {
    normalizeEmail: (e: string) => e.trim().toLowerCase(),
    allowVerifyAttempt: async () => true,
    verifyCode: async () => (codeValid ? { ok: true, userId: "u1" } : { ok: false }),
  },
});
const POST = async (request: Request) => (await import("@/app/api/email-verification/verify/route")).POST(request);

/**
 * הרשמה רגילה: התראת מייל למנהל נשלחת פעם אחת, רק אחרי אימות כתובת המייל (נתיב האימות), לא בעת יצירת ההרשמה, דרך תשתית השליחה האמיתית (Resend מדומה ב-fetch), ובלי
 * להכשיל את ההרשמה כשהשליחה נכשלת. המסד מוחלף בכפילים בזיכרון, כמו ב-route.test.ts.
 */

type Json = Record<string, unknown>;
const db = prisma as unknown as Record<string, Record<string, unknown>>;
const tx = prisma as unknown as { $transaction: unknown };
const originals: Record<string, unknown> = {};
let users: Json[] = [];
let kv: Map<string, Json>;
let calls: { url: string; body: Json; key: string }[] = [];
let resendStatus = 200;
const realFetch = globalThis.fetch;
const ENV_KEYS = ["NEW_USER_ALERT_EMAIL", "EMAIL_PROVIDER", "RESEND_API_KEY", "EMAIL_STAGING_ALLOWLIST", "RENDER_EXTERNAL_HOSTNAME", "PAYMENT_ALERT_EMAIL"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

function request(body: Json) {
  return new Request("http://local.test/api/email-verification/verify", {
    method: "POST",
    headers: { "Content-Type": "application/json", "sec-fetch-site": "same-origin" },
    body: JSON.stringify({ email: "valid@test.local", code: "123456", ...body }),
  });
}

beforeEach(() => {
  codeValid = true;
  users = [
    {
      id: "u1",
      status: "PENDING",
      role: "CLIENT",
      createdAt: new Date("2026-12-07T10:05:00Z"),
      name: "דני לוי",
      firstName: "דני",
      lastName: "לוי",
      email: "valid@test.local",
      phone: "0501110001",
      idNumber: "123456782",
      adultDeclaredAt: new Date(),
    },
  ];
  kv = new Map();
  calls = [];
  resendStatus = 200;
  process.env.NEW_USER_ALERT_EMAIL = "qa-inbox@example.test";
  process.env.EMAIL_PROVIDER = "resend";
  process.env.RESEND_API_KEY = "test-key";
  process.env.EMAIL_STAGING_ALLOWLIST = "qa-inbox@example.test";
  delete process.env.RENDER_EXTERNAL_HOSTNAME;
  delete process.env.PAYMENT_ALERT_EMAIL;
  const stubs: Record<string, [Record<string, unknown>, string, unknown]> = {
    userFindUnique: [db.user, "findUnique", async ({ where }: { where: { id?: string } }) => (where.id ? (users.find((u) => u.id === where.id) ?? null) : null)],
    userFindFirst: [db.user, "findFirst", async () => null],
    userCreate: [
      db.user,
      "create",
      async ({ data }: { data: Json }) => {
        const row = { id: `u${users.length + 1}`, status: "PENDING", role: "CLIENT", createdAt: new Date("2026-12-07T10:05:00Z"), ...data };
        users.push(row);
        return row;
      },
    ],
    versionFindUnique: [db.legalDocumentVersion, "findUnique", async () => ({ id: "v1", publishedAt: new Date("2026-01-01T00:00:00Z") })],
    versionCreate: [db.legalDocumentVersion, "create", async () => ({ id: "v1", publishedAt: new Date("2026-01-01T00:00:00Z") })],
    acceptFindFirst: [db.legalAcceptance, "findFirst", async () => null],
    acceptCreate: [db.legalAcceptance, "create", async () => ({ id: "a1" })],
    kvCreateMany: [
      db.mockProviderRecord,
      "createMany",
      async ({ data }: { data: { key: string; data: Json }[] }) => {
        let count = 0;
        for (const r of data) {
          if (kv.has(r.key)) continue;
          kv.set(r.key, r.data);
          count++;
        }
        return { count };
      },
    ],
    kvFindUnique: [db.mockProviderRecord, "findUnique", async ({ where }: { where: { key: string } }) => (kv.has(where.key) ? { key: where.key, data: kv.get(where.key) } : null)],
    kvUpdate: [db.mockProviderRecord, "update", async ({ where, data }: { where: { key: string }; data: { data: Json } }) => (kv.set(where.key, data.data), {})],
    kvDeleteMany: [db.mockProviderRecord, "deleteMany", async ({ where }: { where: { key: string } }) => ({ count: kv.delete(where.key) ? 1 : 0 })],
  };
  for (const [name, [obj, method, fn]] of Object.entries(stubs)) {
    originals[name] = obj[method];
    obj[method] = fn;
  }
  originals.tx = tx.$transaction;
  tx.$transaction = async (fn: (t: unknown) => unknown) => fn(prisma);
  globalThis.fetch = (async (url: string, init: { body: string; headers: Record<string, string> }) => {
    calls.push({ url, body: JSON.parse(init.body), key: init.headers["Idempotency-Key"] });
    return new Response(JSON.stringify({ id: "m1", name: "x" }), { status: resendStatus });
  }) as never;
  (beforeEach as unknown as { stubs?: typeof stubs }).stubs = stubs;
});

afterEach(() => {
  const stubs = (beforeEach as unknown as { stubs: Record<string, [Record<string, unknown>, string, unknown]> }).stubs;
  for (const [name, [obj, method]] of Object.entries(stubs)) obj[method] = originals[name];
  tx.$transaction = originals.tx;
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

test("אימות מוצלח: נשלח מייל אחד לנמען ההתראה, עם הפרטים הנכונים וללא ת\"ז או סיסמה", async () => {
  const res = await POST(request({}));
  assert.equal(res.status, 200);
  assert.equal(calls.length, 1);
  const mail = calls[0].body as { to: string[]; subject: string; text: string; html: string };
  assert.deepEqual(mail.to, ["qa-inbox@example.test"]);
  assert.equal(mail.subject, "[Staging] הקפסולה | משתמש חדש ממתין לאישור");
  for (const part of ["דני לוי", "valid@test.local", "0501110001", "12:05", "http://local.test/admin/users"]) assert.ok(mail.text.includes(part), part);
  assert.ok(!mail.text.includes("123456782") && !mail.html.includes("123456782"));
  assert.equal(calls[0].key, "new-user-alert-u1");
});

test("קוד שגוי או פורמט לא תקין: לא נשלחת התראה", async () => {
  codeValid = false;
  assert.equal((await POST(request({}))).status, 400);
  codeValid = true;
  assert.equal((await POST(request({ code: "12ab56" }))).status, 400);
  assert.equal(calls.length, 0);
});

test("כשל בשליחת המייל (Resend 500): האימות מצליח, הכשל נרשם בלוג והתראה נשארת ממתינה לניסיון חוזר", async () => {
  resendStatus = 500;
  const errors: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(" "));
  try {
    const res = await POST(request({}));
    assert.equal(res.status, 200);
  } finally {
    console.error = orig;
  }
  assert.ok(errors.some((e) => e.includes("[new-user-alert] send failed") && e.includes("resend_500")));
  assert.ok(errors.every((e) => !e.includes("valid@test.local")));
  assert.ok(kv.has("new-user-alert:pending:u1"));
  assert.ok(!kv.has("new-user-alert:sent:u1"));
});

test("ספק מייל לא מוגדר: האימות מצליח ללא חריגה", async () => {
  delete process.env.RESEND_API_KEY;
  const orig = console.error;
  console.error = () => {};
  try {
    assert.equal((await POST(request({}))).status, 200);
  } finally {
    console.error = orig;
  }
  assert.equal(calls.length, 0);
  assert.ok(kv.has("new-user-alert:pending:u1"));
});

test("Staging ללא כתובת מפורשת, או עם כתובת שאינה ב-EMAIL_STAGING_ALLOWLIST: לא נשלח כלום והאימות מצליח", async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    delete process.env.NEW_USER_ALERT_EMAIL;
    assert.equal((await POST(request({}))).status, 200);
    process.env.NEW_USER_ALERT_EMAIL = "newusers@caps.co.il"; // מוגדר אך אינו ברשימה (ברשימה רק qa-inbox)
    assert.equal((await POST(request({}))).status, 200);
  } finally {
    console.warn = warn;
  }
  assert.equal(calls.length, 0);
});

test("Staging: כתובת העסק נשלחת רק כשהיא מוגדרת ב-NEW_USER_ALERT_EMAIL וגם ב-EMAIL_STAGING_ALLOWLIST, עם [Staging] בכותרת", async () => {
  process.env.NEW_USER_ALERT_EMAIL = "newusers@caps.co.il";
  process.env.EMAIL_STAGING_ALLOWLIST = "newusers@caps.co.il";
  assert.equal((await POST(request({}))).status, 200);
  assert.equal(calls.length, 1);
  const mail = calls[0].body as { to: string[]; subject: string };
  assert.deepEqual(mail.to, ["newusers@caps.co.il"]);
  assert.equal(mail.subject, "[Staging] הקפסולה | משתמש חדש ממתין לאישור");
});
