import { after, before, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

/**
 * רגרסיה לזרימת ההרשמה מקצה לקצה (נתיבי ה-API האמיתיים, מסד אמיתי): כשל בשליחת קוד, קוד שנשלח וטרם אומת, קוד שגוי/פג תוקף,
 * אימות מוצלח, אימותים מקבילים, ניסיון אישור מנהל לפני אימות, והרשמה דרך Google. הנחת היסוד: משתמש שלא אימת מייל אינו ממתין לאישור
 * (לא ברשימה, לא נספר, לא ניתן לאישור) ואין התראה למנהל לפני אימות; אחריו - התראה אחת בלבד.
 * רצות רק כש-REGFLOW_TEST_DATABASE_URL מוגדר (npm run test:db -- regflow).
 *
 * למה הבדיקות הקודמות לא זיהו את הפער: הן בדקו כל נתיב בבידוד מול מסד מדומה (הרשמה, אימות, ההתראה), ולא את מה שמנהל רואה ויכול לעשות
 * על משתמש שנוצר אך טרם אומת (רשימת המשתמשים ואישור דרך ה-API). זו בדיוק התפר שבין הנתיבים, ולכן כאן הבדיקה עוברת דרך כולם.
 */
const testUrl = process.env.REGFLOW_TEST_DATABASE_URL;

const ADMIN_ALERT = "alerts@example.test";
const ALLOWED = "newbie@example.test";
const NOT_ALLOWED = "stranger@elsewhere.test";

describe("הרשמה, אימות והתראת מנהל מול מסד נתונים", { skip: !testUrl && "REGFLOW_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let session: { user: { id: string; role?: string } } | null = null;
  let mails: { to: string; subject: string; text: string }[] = [];
  const realFetch = globalThis.fetch;
  const envKeys = ["EMAIL_PROVIDER", "RESEND_API_KEY", "EMAIL_STAGING_ALLOWLIST", "NEW_USER_ALERT_EMAIL", "AUTH_SECRET"] as const;
  const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));

  mock.module("@/auth", { namedExports: { auth: async () => session } });

  const json = (body: unknown, extra: Record<string, string> = {}) => ({
    method: "POST",
    headers: { "Content-Type": "application/json", "sec-fetch-site": "same-origin", "cf-connecting-ip": "10.1.1.1", ...extra },
    body: JSON.stringify(body),
  });
  const REG = { firstName: "דנה", lastName: "כהן", phone: "0501234001", idNumber: "000300103", password: "Capsula-Reg-Test-91", adultDeclaration: true, termsAccepted: true };
  const register = async (email: string, over: Record<string, unknown> = {}) =>
    (await import("@/app/api/register/route")).POST(new Request("http://local.test/api/register", json({ ...REG, email, ...over })));
  const verify = async (email: string, code: string) =>
    (await import("@/app/api/email-verification/verify/route")).POST(new Request("http://local.test/api/email-verification/verify", json({ email, code }, { "cf-connecting-ip": "10.2.2.2" })));
  const adminList = async () => {
    const res = await (await import("@/app/api/admin/users/route")).GET(new Request("http://local.test/api/admin/users?page=1&pageSize=50"));
    return (await res.json()) as { users: { id: string; email: string | null; status: string }[]; total: number };
  };
  const approve = async (id: string, body: Record<string, unknown> = { status: "APPROVED", gender: "FEMALE" }) =>
    (await import("@/app/api/admin/users/[id]/route")).PATCH(
      new Request(`http://local.test/api/admin/users/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ id }) },
    );
  const codeFor = (email: string) => {
    const mail = [...mails].reverse().find((m) => m.to === email && m.subject.includes("קוד אימות"));
    assert.ok(mail, "לא נשלח מייל קוד");
    return mail.text.match(/\b(\d{6})\b/)![1];
  };
  const alerts = () => mails.filter((m) => m.to === ADMIN_ALERT);
  const wrong = (code: string) => (code === "000000" ? "000001" : "000000");
  const asAdmin = async () => {
    const admin = await prisma.user.upsert({
      where: { email: "admin@example.test" },
      update: {},
      create: { name: "מנהל", email: "admin@example.test", role: "ADMIN", status: "APPROVED", passwordHash: "x", emailVerifiedAt: new Date() },
    });
    session = { user: { id: admin.id, role: "ADMIN" } };
  };

  before(async () => {
    const parsed = new URL(testUrl!);
    if (!["localhost", "127.0.0.1"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test")) throw new Error("מסד בדיקות מקומי בלבד");
    const { PrismaClient } = await import("@/generated/prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: testUrl }) });
    process.env.DATABASE_URL = testUrl;
    process.env.AUTH_SECRET ??= "test-secret-for-register-flow";
    process.env.EMAIL_PROVIDER = "resend";
    process.env.RESEND_API_KEY = "re_test";
    process.env.NEW_USER_ALERT_EMAIL = ADMIN_ALERT;
  });
  beforeEach(async () => {
    process.env.EMAIL_STAGING_ALLOWLIST = `${ALLOWED},${ADMIN_ALERT}`;
    mails = [];
    session = null;
    globalThis.fetch = (async (_url: string, init: { body: string }) => {
      const b = JSON.parse(init.body) as { to: string[]; subject: string; text: string };
      mails.push({ to: b.to[0], subject: b.subject, text: b.text });
      return new Response(JSON.stringify({ id: `m${mails.length}` }), { status: 200 });
    }) as never;
    await prisma.mockProviderRecord.deleteMany({});
    await prisma.emailVerification.deleteMany({});
    await prisma.pinThrottle.deleteMany({});
    await prisma.oAuthAccount.deleteMany({});
    await prisma.user.deleteMany({});
  });
  after(async () => {
    globalThis.fetch = realFetch;
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    await prisma?.$disconnect();
  });

  test("1. כשל בשליחת הקוד: אין משתמש ממתין, אין התראה, ואפשר לנסות שוב ולהשלים את ההרשמה", async () => {
    const errors: string[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => void errors.push(a.join(" "));
    try {
      const res = await register(NOT_ALLOWED);
      assert.equal(res.status, 503);
    } finally {
      console.error = orig;
    }
    assert.ok(errors.some((e) => e.includes("recipient_not_allowed")));
    assert.equal(await prisma.user.count({ where: { email: NOT_ALLOWED } }), 0);
    assert.equal(await prisma.emailVerification.count(), 0);
    assert.equal(alerts().length, 0);
    await asAdmin();
    assert.equal((await adminList()).users.some((u) => u.email === NOT_ALLOWED), false);
    // הכתובת נוספה לרשימת ההיתרים: אותה הרשמה בדיוק מצליחה
    process.env.EMAIL_STAGING_ALLOWLIST += `,${NOT_ALLOWED}`;
    assert.equal((await register(NOT_ALLOWED)).status, 201);
    assert.equal((await verify(NOT_ALLOWED, codeFor(NOT_ALLOWED))).status, 200);
    assert.equal(alerts().length, 1);
  });

  test("2. קוד נשלח וטרם אומת: לא ברשימה ולא נספר, אין התראה, ואי אפשר לאשר דרך ה-API", async () => {
    assert.equal((await register(ALLOWED)).status, 201);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: ALLOWED } });
    assert.equal(u.signupPending, true);
    assert.equal(u.status, "PENDING");
    assert.equal(alerts().length, 0);
    await asAdmin();
    const list = await adminList();
    assert.equal(list.users.some((x) => x.id === u.id), false);
    assert.equal(list.total, 1); // המנהל בלבד
    const res = await approve(u.id);
    assert.equal(res.status, 409);
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).status, "PENDING");
    // גם בקשה חוזרת להרשמה באותה כתובת לא יוצרת התראה
    await register(ALLOWED);
    assert.equal(alerts().length, 0);
  });

  test("3. קוד שגוי או פג תוקף: נדחה, והמשתמש נשאר לא מאומת בלי התראה", async () => {
    await register(ALLOWED);
    const code = codeFor(ALLOWED);
    assert.equal((await verify(ALLOWED, wrong(code))).status, 400);
    await prisma.emailVerification.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await verify(ALLOWED, code)).status, 400);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: ALLOWED } });
    assert.equal(u.signupPending, true);
    assert.equal(u.emailVerifiedAt, null);
    assert.equal(alerts().length, 0);
  });

  test("4. אימות מוצלח: המשתמש הופך לממתין לאישור (ברשימה), נשלחת התראה אחת, ורק עכשיו אפשר לאשר", async () => {
    await register(ALLOWED);
    const res = await verify(ALLOWED, codeFor(ALLOWED));
    assert.equal(res.status, 200);
    const u = await prisma.user.findUniqueOrThrow({ where: { email: ALLOWED } });
    assert.equal(u.signupPending, false);
    assert.ok(u.emailVerifiedAt);
    assert.equal(u.status, "PENDING");
    assert.equal(alerts().length, 1);
    await asAdmin();
    const entry = (await adminList()).users.find((x) => x.id === u.id);
    assert.equal(entry?.status, "PENDING");
    assert.equal((await approve(u.id)).status, 200);
    // קוד שכבר נוצל אינו פועל שוב ואינו שולח התראה נוספת
    assert.equal((await verify(ALLOWED, codeFor(ALLOWED))).status, 400);
    assert.equal(alerts().length, 1);
  });

  test("5. אימותים מקבילים באותו קוד: אחד מצליח, התראה אחת בלבד", async () => {
    await register(ALLOWED);
    const code = codeFor(ALLOWED);
    const results = await Promise.all(Array.from({ length: 6 }, () => verify(ALLOWED, code)));
    assert.equal(results.filter((r) => r.status === 200).length, 1);
    assert.equal(alerts().length, 1);
  });

  test("6. אישור מנהל לפני אימות המייל נדחה גם כשהבקשה נשלחת ישירות, ואינו משנה את הסטטוס; משתמשים ותיקים לא מושפעים", async () => {
    await register(ALLOWED);
    const pending = await prisma.user.findUniqueOrThrow({ where: { email: ALLOWED } });
    const legacy = await prisma.user.create({
      data: { name: "ותיק", email: "legacy@example.test", passwordHash: "h", status: "PENDING", phone: "0507770001", idNumber: "000300111", createdAt: new Date("2026-11-01T00:00:00Z") },
    });
    await asAdmin();
    assert.equal((await approve(pending.id, { status: "APPROVED", gender: "MALE" })).status, 409);
    assert.equal((await approve(pending.id, { gender: "MALE" })).status, 200); // שינוי שאינו אישור אינו נחסם
    // משתמש ותיק ממתין (ללא אימות מייל) נשאר גלוי וניתן לאישור, כמו לפני השינוי
    const ids = (await adminList()).users.map((u) => u.id);
    assert.ok(ids.includes(legacy.id));
    assert.equal((await approve(legacy.id, { status: "APPROVED", gender: "FEMALE" })).status, 200);
  });

  describe("7. הרשמה דרך Google", () => {
    const profileBody = { firstName: "גל", lastName: "לוי", phone: "0501234099", idNumber: "000300111", adultDeclaration: true, termsAccepted: true };
    const putProfile = async () =>
      (await import("@/app/api/profile/route")).PUT(new Request("http://local.test/api/profile", { ...json(profileBody), method: "PUT" }));
    const google = async (sub: string, email: string, extra: Record<string, unknown> = {}) => {
      const { resolveGoogleLogin } = await import("@/lib/google-auth");
      const r = await resolveGoogleLogin({ sub, email, emailVerified: true, givenName: "גל", familyName: "לוי", ...extra }, null, prisma as never);
      assert.ok(r.ok);
      return (r as { userId: string }).userId;
    };

    test("כתובת Gmail (מהימנה): אין התראה בכניסה, התראה אחת רק אחרי השלמת הפרופיל", async () => {
      const id = await google("g-1", "gal@gmail.com");
      session = { user: { id } };
      assert.equal(alerts().length, 0);
      assert.equal((await putProfile()).status, 200);
      assert.equal(alerts().length, 1);
      assert.equal((await putProfile()).status, 200);
      assert.equal(alerts().length, 1);
    });

    /** מה שמנהל רואה: רשימה, מונה הממתינים (סינון לפי סטטוס), מונה לוח הבקרה וחיפוש הלקוחות הכספי */
    const adminSees = async (id: string) => {
      await asAdmin();
      const { unverifiedNewUserWhere } = await import("@/lib/unverified-signup");
      const { searchCustomers } = await import("@/lib/finance/overview");
      const list = await adminList();
      const counted = await prisma.user.findMany({ where: { NOT: unverifiedNewUserWhere }, select: { id: true } });
      const found = await searchCustomers("gmail.com");
      return [list.users.some((u) => u.id === id), counted.some((u) => u.id === id), found.some((u) => u.id === id)];
    };
    const setPassword = async () =>
      (await import("@/app/api/profile/set-password/route")).POST(
        new Request("http://local.test/api/profile/set-password", json({ newPassword: "Capsula-Reg-Test-91" })),
      );

    test("לפני השלמת פרטי החובה: מוסתר ואינו נספר, אין התראה (גם לא מ-cron), אי אפשר לאשר או להגדיר סיסמה, ואפשר להתחבר שוב ולהשלים", async () => {
      const id = await google("g-3", "gal@gmail.com");
      assert.deepEqual(await adminSees(id), [false, false, false]);
      assert.equal((await adminList()).total, 1); // המנהל בלבד

      const res = await approve(id);
      assert.equal(res.status, 409);
      assert.match((await res.json()).error, /טרם השלים את ההרשמה/);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).status, "PENDING");

      const { notifyNewUserPending, retryPendingNewUserAlerts } = await import("@/lib/new-user-alert");
      assert.equal(await notifyNewUserPending({ userId: id, requestUrl: "http://local.test/x" }), false);
      assert.equal(await retryPendingNewUserAlerts({ now: new Date(Date.now() + 3_600_000) }), 0);
      assert.equal(alerts().length, 0);
      await prisma.mockProviderRecord.deleteMany({}); // ניסיון השליחה שלמעלה תפס את חלון הזמן הנוכחי

      session = { user: { id } };
      assert.equal((await setPassword()).status, 409);
      const { createPasswordReset } = await import("@/lib/password-reset");
      assert.equal(await createPasswordReset(prisma as never, "gal@gmail.com", "http://local.test"), null);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id } })).passwordHash, null);

      assert.equal(await google("g-3", "gal@gmail.com"), id);
      session = { user: { id } };
      assert.equal((await putProfile()).status, 200);
      assert.equal(alerts().length, 1);
      assert.deepEqual(await adminSees(id), [true, true, true]);
      session = { user: { id } };
      assert.equal((await setPassword()).status, 200);
      assert.deepEqual(await adminSees(id), [true, true, true]);
      assert.equal((await approve(id)).status, 200);
    });

    test("משתמשים קיימים: Google ממתין בלי פלאפון/ת\"ז מוסתר; מאושר, חסום וחשבון עם סיסמה שקושר ל-Google אינם מושפעים", async () => {
      const old = new Date("2026-11-27T00:00:00Z");
      const make = (key: string, data: Record<string, unknown> = {}) =>
        prisma.user.create({
          data: {
            name: key, firstName: "א", lastName: "ב", email: `${key}@gmail.com`, createdAt: old, emailVerifiedAt: old,
            oauthAccounts: { create: { provider: "google", providerAccountId: key, email: `${key}@gmail.com` } },
            ...data,
          },
        });
      const noDetails = await make("nodetails");
      const noId = await make("noid", { phone: "0507770002", adultDeclaredAt: old });
      const complete = await make("complete", { phone: "0507770003", idNumber: "000300129", adultDeclaredAt: old });
      const approved = await make("approved", { status: "APPROVED" });
      const blocked = await make("blocked", { status: "BLOCKED" });
      const linked = await make("linked", { passwordHash: "h" });

      for (const u of [noDetails, noId]) {
        assert.deepEqual(await adminSees(u.id), [false, false, false], u.name);
        assert.equal((await approve(u.id)).status, 409, u.name);
      }
      for (const u of [complete, approved, blocked, linked]) assert.deepEqual(await adminSees(u.id), [true, true, true], u.name);
      assert.equal((await approve(complete.id)).status, 200);
    });

    test("כתובת חיצונית (לא מהימנה): מוסתר, אין התראה גם אחרי השלמת פרופיל, ולא ניתן לאשר; אחרי קוד נכון - התראה אחת", async () => {
      process.env.EMAIL_STAGING_ALLOWLIST += ",gal@yahoo.test";
      const id = await google("g-2", "gal@yahoo.test");
      session = { user: { id } };
      assert.equal((await putProfile()).status, 200);
      assert.equal(alerts().length, 0);
      await asAdmin();
      assert.equal((await adminList()).users.some((u) => u.id === id), false);
      assert.equal((await approve(id)).status, 409);

      const { sendVerificationCode } = await import("@/lib/email-verification-flow");
      assert.equal((await sendVerificationCode(prisma as never, { userId: id, email: "gal@yahoo.test", ip: "10.3.3.3" })).outcome, "sent");
      assert.equal((await verify("gal@yahoo.test", codeFor("gal@yahoo.test"))).status, 200);
      assert.equal(alerts().length, 1);
      assert.ok((await adminList()).users.some((u) => u.id === id));
    });
  });
});
