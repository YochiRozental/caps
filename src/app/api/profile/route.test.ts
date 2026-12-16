import { afterEach, beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/**
 * השלמת פרטים (PUT /api/profile): הרשמה דרך Google מסתיימת כאן, ולכן רק כאן נשלחת למנהל התראת "משתמש חדש ממתין לאישור":
 * פעם אחת בלבד (גם בהשלמה חוזרת ובבקשות מקבילות), לא לפני ההשלמה, לא למי שנרשם בסיסמה (קיבל התראה בהרשמה) ולא למי שכבר
 * אושר, ובלי להכשיל את השמירה כשהשליחה נכשלת. מדמים התחברות ומסד; המייל עובר בתשתית האמיתית (Resend מדומה ב-fetch).
 */

type Json = Record<string, unknown>;
let session: { user: { id: string } } | null = { user: { id: "g1" } };
let user: Json;
let googleLinked = true;
let kv: Map<string, Json>;
let calls: { body: Json; key: string }[] = [];
let resendStatus = 200;
let acceptances = 0;

const fakeDb = {
  user: {
    findUnique: async ({ where }: { where: { id: string } }) => (where.id === user.id ? { ...user } : null),
    findFirst: async () => null,
    deleteMany: async () => ({ count: 0 }),
    update: async ({ data }: { data: Json }) => ((user = { ...user, ...data }), user),
  },
  oAuthAccount: { count: async () => (googleLinked ? 1 : 0) },
  mockProviderRecord: {
    createMany: async ({ data }: { data: { key: string; data: Json }[] }) => {
      let count = 0;
      for (const r of data) {
        if (!kv.has(r.key)) {
          kv.set(r.key, r.data);
          count++;
        }
      }
      return { count };
    },
    findUnique: async ({ where }: { where: { key: string } }) => (kv.has(where.key) ? { key: where.key, data: kv.get(where.key) } : null),
    update: async ({ where, data }: { where: { key: string }; data: { data: Json } }) => (kv.set(where.key, data.data), {}),
    deleteMany: async ({ where }: { where: { key: string } }) => ({ count: kv.delete(where.key) ? 1 : 0 }),
  },
  $transaction: async (fn: (tx: unknown) => unknown) => fn(fakeDb),
};

mock.module("@/auth", { namedExports: { auth: async () => session } });
mock.module("@/lib/prisma", { namedExports: { prisma: fakeDb } });
mock.module("@/lib/legal", {
  namedExports: {
    LEGAL_ACCEPTANCE_ERROR: "יש לאשר את התקנון",
    registrationAcceptanceRequired: async () => user.status === "PENDING" && acceptances === 0,
    ensureCurrentLegalVersions: async () => ({}),
    recordRegistrationAcceptance: async () => void acceptances++,
  },
});

const loadPut = async () => (await import("@/app/api/profile/route")).PUT;

const ENV_KEYS = ["NEW_USER_ALERT_EMAIL", "EMAIL_PROVIDER", "RESEND_API_KEY", "EMAIL_STAGING_ALLOWLIST", "RENDER_EXTERNAL_HOSTNAME"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;

const BODY = { firstName: "דני", lastName: "לוי", phone: "0501110001", idNumber: "123456782", adultDeclaration: true, termsAccepted: true };
const put = async (body: Json = BODY) => (await loadPut())(new Request("http://local.test/api/profile", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }));

beforeEach(() => {
  session = { user: { id: "g1" } };
  user = { id: "g1", name: "dani@gmail.test", firstName: null, lastName: null, email: "dani@gmail.test", phone: null, idNumber: null, role: "CLIENT", status: "PENDING", createdAt: new Date("2026-12-07T10:05:00Z"), adultDeclaredAt: null, emailVerifiedAt: new Date() };
  googleLinked = true;
  kv = new Map();
  calls = [];
  resendStatus = 200;
  acceptances = 0;
  process.env.NEW_USER_ALERT_EMAIL = "qa-inbox@example.test";
  process.env.EMAIL_PROVIDER = "resend";
  process.env.RESEND_API_KEY = "test-key";
  process.env.EMAIL_STAGING_ALLOWLIST = "qa-inbox@example.test";
  delete process.env.RENDER_EXTERNAL_HOSTNAME;
  globalThis.fetch = (async (_url: string, init: { body: string; headers: Record<string, string> }) => {
    calls.push({ body: JSON.parse(init.body), key: init.headers["Idempotency-Key"] });
    return new Response(JSON.stringify({ id: "m1", name: "x" }), { status: resendStatus });
  }) as never;
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

test("Google: אין התראה לפני השלמת הפרטים, ואחרי ההשלמה נשלח מייל אחד עם הפרטים שהושלמו", async () => {
  // כניסה ראשונה / חזרה בלי להשלים פרטים: אין קריאה ל-PUT ולכן אין התראה
  assert.equal(calls.length, 0);
  // השלמה שנכשלה בולידציה (בלי אישור תקנון): אין התראה
  assert.equal((await put({ ...BODY, termsAccepted: false })).status, 400);
  assert.equal(calls.length, 0);

  assert.equal((await put()).status, 200);
  assert.equal(calls.length, 1);
  const mail = calls[0].body as { to: string[]; subject: string; text: string; html: string };
  assert.deepEqual(mail.to, ["qa-inbox@example.test"]);
  assert.ok(mail.subject.endsWith("הקפסולה | משתמש חדש ממתין לאישור"));
  for (const part of ["דני לוי", "dani@gmail.test", "0501110001", "http://local.test/admin/users"]) assert.ok(mail.text.includes(part), part);
  assert.ok(!mail.text.includes("123456782") && !mail.html.includes("123456782"));
  assert.equal(calls[0].key, "new-user-alert-g1");
});

test("Google: השלמת פרטים חוזרת, התחברות חוזרת ובקשות מקבילות אינן שולחות התראה נוספת", async () => {
  const results = await Promise.all([put(), put(), put()]);
  assert.ok(results.every((r) => r.status === 200));
  assert.equal(calls.length, 1);
  assert.equal((await put({ ...BODY, firstName: "דניאל" })).status, 200);
  assert.equal((await put()).status, 200);
  assert.equal(calls.length, 1);
});

test("Google: כשל בשליחה אינו מכשיל את השמירה, נרשם בלוג ונשאר לניסיון חוזר; השלמה חוזרת באותו חלון אינה שולחת כפילות", async () => {
  resendStatus = 500;
  const errors: string[] = [];
  const orig = console.error;
  console.error = (...a: unknown[]) => void errors.push(a.join(" "));
  try {
    const res = await put();
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true });
    assert.equal(user.firstName, "דני"); // הפרטים נשמרו
    assert.ok(errors.some((e) => e.includes("[new-user-alert] send failed") && e.includes("resend_500")));
    assert.ok(kv.has("new-user-alert:pending:g1"));
    const before = calls.length;
    resendStatus = 200;
    assert.equal((await put()).status, 200);
    assert.equal(calls.length, before); // אותו חלון: ניסיון חוזר רק מה-cron
  } finally {
    console.error = orig;
  }
});

test("משתמש שנרשם בסיסמה (לא Google) או שכבר אושר: אין התראה מהשלמת פרטים", async () => {
  googleLinked = false;
  assert.equal((await put()).status, 200);
  assert.equal(calls.length, 0);

  googleLinked = true;
  user = { ...user, status: "APPROVED" };
  assert.equal((await put()).status, 200);
  assert.equal(calls.length, 0);
});

test("Staging ללא כתובת בדיקה מפורשת: השלמת הפרטים מצליחה ולא נשלח מייל", async () => {
  delete process.env.NEW_USER_ALERT_EMAIL;
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal((await put()).status, 200);
  } finally {
    console.warn = warn;
  }
  assert.equal(calls.length, 0);
});

test("לקוח משנה שם; טלפון ומספר זהות קיימים משתנים דרך ההנהלה בלבד, ומילוי ראשון נשאר אפשרי", async () => {
  user = { ...user, role: "CLIENT", status: "APPROVED", firstName: "דני", lastName: "לוי", phone: "0501110001", idNumber: "123456782", adultDeclaredAt: new Date() };
  assert.equal((await put({ ...BODY, phone: "0502220002" })).status, 403);
  assert.equal((await put({ ...BODY, idNumber: "111111118" })).status, 403);
  assert.equal(user.phone, "0501110001");
  assert.equal(user.idNumber, "123456782");
  assert.equal((await put({ ...BODY, firstName: "רון" })).status, 200);
  assert.equal(user.firstName, "רון");
  user = { ...user, phone: null, idNumber: null };
  assert.equal((await put({ ...BODY, phone: "0502220002" })).status, 200);
  assert.equal(user.phone, "0502220002");
});
