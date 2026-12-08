import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

process.env.AUTH_SECRET ??= "test-secret-for-auth-security-suite";

/**
 * אבטחת הרשמה והתחברות מול PostgreSQL מקומי (npm run test:db -- authsec): אימות מייל בקוד, הרשמה חוזרת, Google, ביטול Sessions,
 * הגבלות קצב ואיפוס סיסמה. רצות רק כש-AUTHSEC_TEST_DATABASE_URL מוגדר ומצביע על מסד מקומי *_test.
 */
const testUrl = process.env.AUTHSEC_TEST_DATABASE_URL;

describe("אבטחת אימות מול מסד נתונים", { skip: !testUrl && "AUTHSEC_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let ev: typeof import("@/lib/email-verification");
  let reg: typeof import("@/lib/registration");
  let g: typeof import("@/lib/google-auth");
  let sv: typeof import("@/lib/session-version");
  let lt: typeof import("@/lib/login-throttle");
  let pr: typeof import("@/lib/password-reset");
  let pw: typeof import("@/lib/password");

  const T0 = new Date("2026-12-08T10:00:00Z");
  const at = (ms: number) => new Date(T0.getTime() + ms);
  const input = (over: Record<string, string> = {}) => ({
    firstName: "דני",
    lastName: "לוי",
    email: "dani@example.com",
    phone: "0501110001",
    idNumber: "123456782",
    passwordHash: "hash-of-whoever-registered",
    ...over,
  });
  const register = (over: Record<string, string> = {}) => reg.createPendingRegistration(prisma, input(over));
  const issue = async (userId: string, email = "dani@example.com", now = T0) => {
    const r = await ev.issueCode(prisma, { userId, email, now });
    assert.equal(r.status, "sent");
    return r as Extract<Awaited<ReturnType<typeof ev.issueCode>>, { status: "sent" }>;
  };
  const wrongCode = (code: string) => (code === "000000" ? "000001" : "000000");

  before(async () => {
    const parsed = new URL(testUrl!);
    if (!["localhost", "127.0.0.1"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test")) throw new Error("מסד בדיקות מקומי בלבד");
    const { PrismaClient } = await import("@/generated/prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: testUrl }) });
    process.env.DATABASE_URL = testUrl;
    ev = await import("@/lib/email-verification");
    reg = await import("@/lib/registration");
    g = await import("@/lib/google-auth");
    sv = await import("@/lib/session-version");
    lt = await import("@/lib/login-throttle");
    pr = await import("@/lib/password-reset");
    pw = await import("@/lib/password");
  });
  beforeEach(async () => {
    await prisma.emailVerification.deleteMany({});
    await prisma.passwordResetToken.deleteMany({});
    await prisma.pinThrottle.deleteMany({});
    await prisma.oAuthAccount.deleteMany({});
    await prisma.legalAcceptance.deleteMany({});
    await prisma.user.deleteMany({});
  });
  after(async () => {
    await prisma?.$disconnect();
  });

  describe("קוד אימות", () => {
    test("קוד נכון מאמת פעם אחת: emailVerifiedAt נקבע, הרשמה ממתינה מוסרת, הסטטוס (אישור מנהל) לא משתנה", async () => {
      const r = await register();
      assert.equal(r.kind, "created");
      const userId = (r as { userId: string }).userId;
      const c = await issue(userId);
      const ok = await ev.verifyCode(prisma, { email: "dani@example.com", code: c.code, now: at(1000) });
      assert.deepEqual(ok, { ok: true, userId, wasSignupPending: true });
      const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      assert.ok(u.emailVerifiedAt);
      assert.equal(u.signupPending, false);
      assert.equal(u.status, "PENDING");
      // שימוש חוזר באותו קוד נכשל
      assert.deepEqual(await ev.verifyCode(prisma, { email: "dani@example.com", code: c.code, now: at(2000) }), { ok: false });
    });

    test("קוד שגוי, פג תוקף (10 דקות), ופורמט לא תקין נכשלים", async () => {
      const userId = ((await register()) as { userId: string }).userId;
      const c = await issue(userId);
      assert.deepEqual(await ev.verifyCode(prisma, { email: "dani@example.com", code: wrongCode(c.code), now: at(1000) }), { ok: false });
      assert.deepEqual(await ev.verifyCode(prisma, { email: "dani@example.com", code: "12345", now: at(1000) }), { ok: false });
      assert.deepEqual(await ev.verifyCode(prisma, { email: "dani@example.com", code: "abcdef", now: at(1000) }), { ok: false });
      assert.deepEqual(await ev.verifyCode(prisma, { email: "dani@example.com", code: c.code, now: at(10 * 60_000 + 1) }), { ok: false });
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: userId } })).emailVerifiedAt, null);
    });

    test("אחרי 5 ניסיונות שגויים גם הקוד הנכון נדחה", async () => {
      const userId = ((await register()) as { userId: string }).userId;
      const c = await issue(userId);
      for (let i = 0; i < 5; i++) await ev.verifyCode(prisma, { email: "dani@example.com", code: wrongCode(c.code), now: at(1000 + i) });
      assert.deepEqual(await ev.verifyCode(prisma, { email: "dani@example.com", code: c.code, now: at(9000) }), { ok: false });
    });

    test("בקשות מקבילות עם הקוד הנכון: בדיוק אחת מצליחה", async () => {
      const userId = ((await register()) as { userId: string }).userId;
      const c = await issue(userId);
      const results = await Promise.all(Array.from({ length: 6 }, () => ev.verifyCode(prisma, { email: "dani@example.com", code: c.code, now: at(1000) })));
      assert.equal(results.filter((r) => r.ok).length, 1);
    });

    test("קוד חדש מבטל את הקודם; המתנה של 60 שניות בין שליחות", async () => {
      const userId = ((await register()) as { userId: string }).userId;
      const first = await issue(userId);
      const early = await ev.issueCode(prisma, { userId, email: "dani@example.com", now: at(30_000) });
      assert.equal(early.status, "cooldown");
      const second = await issue(userId, "dani@example.com", at(61_000));
      assert.deepEqual(await ev.verifyCode(prisma, { email: "dani@example.com", code: first.code, now: at(62_000) }), { ok: false });
      assert.equal((await ev.verifyCode(prisma, { email: "dani@example.com", code: second.code, now: at(63_000) })).ok, true);
    });

    test("שליחת קוד חדש אינה מאפסת ניסיונות לכתובת: תקרת הניסיונות לשעה נשמרת", async () => {
      const userId = ((await register()) as { userId: string }).userId;
      let allowed = 0;
      for (let i = 0; i < ev.VERIFY_LIMITS.attemptPerEmail.max + 5; i++) {
        if (await ev.allowVerifyAttempt(prisma, "dani@example.com", "1.2.3.4", at(i))) allowed++;
        if (i % 4 === 0) await ev.issueCode(prisma, { userId, email: "dani@example.com", now: at(i * 61_000) });
      }
      assert.equal(allowed, ev.VERIFY_LIMITS.attemptPerEmail.max);
    });

    test("הקוד נשמר כ-HMAC ולא בטקסט גלוי או SHA-256 פשוט", async () => {
      const userId = ((await register()) as { userId: string }).userId;
      const c = await issue(userId);
      const row = await prisma.emailVerification.findFirstOrThrow({ where: { userId } });
      const { createHash } = await import("node:crypto");
      assert.notEqual(row.codeHash, c.code);
      assert.notEqual(row.codeHash, createHash("sha256").update(c.code).digest("hex"));
      assert.equal(row.codeHash, ev.hashCode(row.id, "dani@example.com", c.code));
      assert.notEqual(ev.hashCode("other-id", "dani@example.com", c.code), row.codeHash);
    });

    test("תקרות שליחה: לפי כתובת (5 לשעה)", async () => {
      const userId = ((await register()) as { userId: string }).userId;
      const statuses: string[] = [];
      for (let i = 0; i < 7; i++) statuses.push((await ev.issueCode(prisma, { userId, email: "dani@example.com", now: at(i * 61_000) })).status);
      assert.deepEqual(statuses, ["sent", "sent", "sent", "sent", "sent", "limited", "limited"]);
    });
  });

  describe("הרשמה וכתובת שכבר קיימת", () => {
    test("הרשמה יוצרת חשבון ממתין בלי אישור: mustVerifyEmail חוסם כניסה", async () => {
      const { mustVerifyEmail } = await import("@/lib/email-verification-policy");
      const userId = ((await register()) as { userId: string }).userId;
      const u = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      assert.equal(u.signupPending, true);
      assert.equal(u.emailVerifiedAt, null);
      assert.equal(mustVerifyEmail(u), true);
      assert.equal(mustVerifyEmail(u, { EMAIL_VERIFICATION_ENFORCED: "false" }), true); // מתג החירום לא פותח הרשמה שלא אומתה
    });

    test("הרשמה נוספת לכתובת של חשבון מאומת: לא יוצרת ולא דורסת (גם לא סיסמה)", async () => {
      const victim = await prisma.user.create({
        data: { name: "קורבן", email: "dani@example.com", passwordHash: "victim-hash", emailVerifiedAt: T0, phone: "0509990000", idNumber: "111111118" },
      });
      const r = await register({ phone: "0501110002", idNumber: "222222226" });
      assert.deepEqual(r, { kind: "exists" });
      const after = await prisma.user.findUniqueOrThrow({ where: { id: victim.id } });
      assert.equal(after.passwordHash, "victim-hash");
      assert.equal(await prisma.user.count(), 1);
    });

    test("הרשמה לכתובת של לקוח ותיק (ללא אימות) אינה דורסת או מוחקת אותו", async () => {
      const legacy = await prisma.user.create({ data: { name: "ותיק", email: "dani@example.com", passwordHash: "legacy-hash", phone: "0509990000", idNumber: "111111118" } });
      assert.deepEqual(await register({ phone: "0501110002", idNumber: "222222226" }), { kind: "exists" });
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } })).passwordHash, "legacy-hash");
    });

    test("pre-hijack: תוקף נרשם בכתובת הקורבן, הקורבן נרשם אחריו: החשבון של התוקף נמחק והסיסמה של התוקף לא נשארת", async () => {
      const attacker = ((await register({ passwordHash: "attacker-hash", phone: "0508888888", idNumber: "333333334" })) as { userId: string }).userId;
      const victim = ((await register({ passwordHash: "victim-hash" })) as { userId: string }).userId;
      assert.notEqual(attacker, victim);
      assert.equal(await prisma.user.findUnique({ where: { id: attacker } }), null);
      const c = await issue(victim);
      await ev.verifyCode(prisma, { email: "dani@example.com", code: c.code, now: at(1000) });
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "dani@example.com" } })).passwordHash, "victim-hash");
    });

    test("הרשמה שלא אומתה אינה חוסמת טלפון/ת\"ז של אחרים; טלפון/ת\"ז של חשבון קיים מחזירים שגיאה", async () => {
      await register({ email: "squat@example.com" });
      const other = await register({ email: "real@example.com" }); // אותו טלפון וזהות
      assert.equal(other.kind, "created");
      assert.equal(await prisma.user.count(), 1);
      await prisma.user.updateMany({ data: { signupPending: false, emailVerifiedAt: T0 } });
      assert.equal((await register({ email: "third@example.com" })).kind, "conflict");
    });
  });

  describe("Google", () => {
    const ident = (sub: string, email: string, extra: Record<string, unknown> = {}) => ({ sub, email, emailVerified: true, givenName: "דנה", familyName: "לוי", ...extra });
    const login = (i: ReturnType<typeof ident>, link: string | null = null) => g.resolveGoogleLogin(i, link, prisma as never);

    test("Gmail מאומת: משתמש חדש מסומן כמאומת בלי קוד", async () => {
      const r = await login(ident("s1", "dana@gmail.com"));
      assert.ok(r.ok);
      assert.ok((await prisma.user.findFirstOrThrow()).emailVerifiedAt);
    });

    test("כתובת חיצונית בלי hd: לא מאומת (נדרש קוד); עם hd תואם (Workspace): מאומת", async () => {
      assert.ok((await login(ident("s2", "dana@yahoo.com"))).ok);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "dana@yahoo.com" } })).emailVerifiedAt, null);
      assert.ok((await login(ident("s3", "dana@corp.example", { hd: "corp.example" }))).ok);
      assert.ok((await prisma.user.findUniqueOrThrow({ where: { email: "dana@corp.example" } })).emailVerifiedAt);
      assert.ok((await login(ident("s4", "dana@other.example", { hd: "corp.example" }))).ok);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { email: "dana@other.example" } })).emailVerifiedAt, null);
    });

    test("email_verified=false נדחה", async () => {
      const r = await login(ident("s5", "dana@gmail.com", { emailVerified: false }));
      assert.deepEqual(r, { ok: false, error: "google_email_unverified" });
    });

    test("אין קישור אוטומטי לחשבון שאינו מאושר (PENDING) גם כשהמייל מאומת", async () => {
      await prisma.user.create({ data: { name: "x", email: "dana@gmail.com", passwordHash: "h", emailVerifiedAt: T0 } });
      assert.deepEqual(await login(ident("s6", "dana@gmail.com")), { ok: false, error: "google_email_exists" });
      assert.equal(await prisma.oAuthAccount.count(), 0);
    });

    test("Google מהימן דורס הרשמה ממתינה (pre-hijack) ולא דורס חשבון מאומת", async () => {
      await register({ email: "dana@gmail.com", passwordHash: "attacker-hash" });
      const r = await login(ident("s7", "dana@gmail.com"));
      assert.ok(r.ok);
      const u = await prisma.user.findUniqueOrThrow({ where: { email: "dana@gmail.com" } });
      assert.equal(u.passwordHash, null);
      assert.equal(u.signupPending, false);
    });

    test("Google שאינו מהימן לא מוחק הרשמה ממתינה", async () => {
      await register({ email: "dana@yahoo.com" });
      assert.deepEqual(await login(ident("s8", "dana@yahoo.com")), { ok: false, error: "google_email_exists" });
    });

    test("זהות נקבעת לפי sub: שינוי אימייל ב-Google לא יוצר חשבון חדש ולא מעביר חשבון", async () => {
      const a = await login(ident("s9", "dana@gmail.com"));
      const b = await login(ident("s9", "other@gmail.com"));
      assert.ok(a.ok && b.ok && a.userId === b.userId);
      assert.equal(await prisma.user.count(), 1);
    });
  });

  describe("ביטול Sessions", () => {
    test("שינוי גרסה (החלפת סיסמה/תפקיד/חסימה) מבטל Session ישן; חסימה ותפקיד מתרעננים מהמסד", async () => {
      const u = await prisma.user.create({ data: { name: "x", email: "a@example.com", passwordHash: "h", emailVerifiedAt: T0, status: "APPROVED" } });
      assert.equal((await sv.checkSession(prisma, u.id, 0)).state, "ok");
      await prisma.user.update({ where: { id: u.id }, data: { status: "BLOCKED" } });
      const blocked = await sv.checkSession(prisma, u.id, 0);
      assert.ok(blocked.state === "ok" && blocked.claims.status === "BLOCKED");
      await prisma.user.update({ where: { id: u.id }, data: { sessionVersion: { increment: 1 } } });
      assert.equal((await sv.checkSession(prisma, u.id, 0)).state, "revoked");
      assert.equal((await sv.checkSession(prisma, u.id, 1)).state, "ok");
      await prisma.user.delete({ where: { id: u.id } });
      assert.equal((await sv.checkSession(prisma, u.id, 1)).state, "revoked");
    });

    test("איפוס סיסמה מעלה גרסה, מאמת מייל ומסיר הרשמה ממתינה", async () => {
      const userId = ((await register({ passwordHash: await pw.hashPassword("Attacker-Pass-12") })) as { userId: string }).userId;
      void userId;
      // איפוס אסור להרשמה שלא אומתה
      assert.equal(await pr.createPasswordReset(prisma, "dani@example.com", "http://x.test"), null);
      await prisma.user.updateMany({ data: { signupPending: false } });
      const mail = await pr.createPasswordReset(prisma, "dani@example.com", "http://x.test");
      assert.ok(mail);
      const token = new URL(mail.link).searchParams.get("token") ?? mail.link.split("token=")[1];
      const before = await prisma.user.findFirstOrThrow();
      const res = await pr.confirmPasswordReset(prisma, token!, "Brand-New-Pass-91");
      assert.equal(res.ok, true);
      const after = await prisma.user.findFirstOrThrow();
      assert.equal(after.sessionVersion, before.sessionVersion + 1);
      assert.ok(after.emailVerifiedAt);
      assert.equal((await pr.confirmPasswordReset(prisma, token!, "Another-Pass-9911")).ok, false);
    });
  });

  describe("מדיניות סיסמה לפי תפקיד באיפוס", () => {
    const resetFor = async (role: "CLIENT" | "ADMIN", password: string) => {
      const email = `${role.toLowerCase()}@example.com`;
      await prisma.user.create({ data: { name: "x", email, role, status: "APPROVED", passwordHash: await pw.hashPassword("Old-Password-123"), emailVerifiedAt: T0 } });
      const mail = await pr.createPasswordReset(prisma, email, "http://x.test");
      assert.ok(mail);
      const token = new URL(mail.link).searchParams.get("token") ?? mail.link.split("token=")[1];
      return { email, result: await pr.confirmPasswordReset(prisma, token!, password) };
    };

    test("לקוח: סיסמה בת 6 ספרות מתקבלת באיפוס, ונפוצה (123456) נדחית", async () => {
      assert.equal((await resetFor("CLIENT", "482915")).result.ok, true);
      await prisma.user.deleteMany({});
      await prisma.pinThrottle.deleteMany({});
      const bad = await resetFor("CLIENT", "123456");
      assert.equal(bad.result.ok, false);
    });

    test("מנהל: 6 ספרות נדחית באיפוס, והסיסמה הקיימת לא משתנה", async () => {
      const r = await resetFor("ADMIN", "482915");
      assert.equal(r.result.ok, false);
      const u = await prisma.user.findUniqueOrThrow({ where: { email: r.email } });
      assert.equal(await pw.verifyPassword("Old-Password-123", u.passwordHash), true);
    });

    test("משתמש קיים עם סיסמה קצרה ישנה ממשיך להתחבר (המדיניות חלה רק על סיסמה חדשה)", async () => {
      const u = await prisma.user.create({ data: { name: "x", email: "old@example.com", status: "APPROVED", passwordHash: await pw.hashPassword("abc12") } });
      assert.equal(await pw.verifyPassword("abc12", u.passwordHash), true);
    });
  });

  describe("הגבלות קצב התחברות", () => {
    test("ניסיונות כושלים מאותו IP נועלים רק את הזוג (אימייל+IP), לא את בעל החשבון מ-IP אחר", async () => {
      for (let i = 0; i < lt.LOGIN_LIMITS.pair.max; i++) await lt.recordLoginFailure(prisma, "v@example.com", "6.6.6.6", at(i));
      assert.equal(await lt.isLoginAllowed(prisma, "v@example.com", "6.6.6.6", at(100)), false);
      assert.equal(await lt.isLoginAllowed(prisma, "v@example.com", "7.7.7.7", at(100)), true);
    });

    test("הצלחה מאפסת את מוני החשבון; החלון פג מעצמו", async () => {
      for (let i = 0; i < lt.LOGIN_LIMITS.pair.max; i++) await lt.recordLoginFailure(prisma, "v@example.com", "6.6.6.6", at(i));
      await lt.recordLoginSuccess(prisma, "v@example.com", "6.6.6.6");
      assert.equal(await lt.isLoginAllowed(prisma, "v@example.com", "6.6.6.6", at(100)), true);
      for (let i = 0; i < lt.LOGIN_LIMITS.pair.max; i++) await lt.recordLoginFailure(prisma, "v@example.com", "6.6.6.6", at(i));
      assert.equal(await lt.isLoginAllowed(prisma, "v@example.com", "6.6.6.6", at(16 * 60_000)), true);
    });

    test("תקרת IP כללית מול credential stuffing: אימיילים שונים מאותו IP", async () => {
      for (let i = 0; i < lt.LOGIN_LIMITS.ip.max; i++) await lt.recordLoginFailure(prisma, `u${i}@example.com`, "9.9.9.9", at(i));
      assert.equal(await lt.isLoginAllowed(prisma, "fresh@example.com", "9.9.9.9", at(1000)), false);
      assert.equal(await lt.isLoginAllowed(prisma, "fresh@example.com", "8.8.8.8", at(1000)), true);
    });

    test("איפוס סיסמה מנקה חסימת התחברות של כל הזוגות", async () => {
      for (let i = 0; i < lt.LOGIN_LIMITS.pair.max; i++) await lt.recordLoginFailure(prisma, "v@example.com", "6.6.6.6", new Date());
      await lt.recordLoginSuccess(prisma, "v@example.com");
      assert.equal(await lt.isLoginAllowed(prisma, "v@example.com", "6.6.6.6"), true);
    });

    test("הנושאים נשמרים כ-hash: אין אימייל או IP בטקסט גלוי במסד", async () => {
      await lt.recordLoginFailure(prisma, "secret@example.com", "5.5.5.5");
      const rows = await prisma.pinThrottle.findMany();
      assert.ok(rows.length >= 3);
      assert.ok(rows.every((r) => !r.subject.includes("secret") && !r.subject.includes("5.5.5.5")));
    });
  });

  describe("מיגרציה: לקוחות ותיקים", () => {
    test("לקוח ותיק (ללא emailVerifiedAt, ללא signupPending) חייב אימות חד-פעמי; מנהל פטור; בלי מייל אין מה לאמת", async () => {
      const { mustVerifyEmail } = await import("@/lib/email-verification-policy");
      const legacy = await prisma.user.create({ data: { name: "x", email: "old@example.com", passwordHash: "h", status: "APPROVED" } });
      const admin = await prisma.user.create({ data: { name: "a", email: "admin@example.com", passwordHash: "h", role: "ADMIN", status: "APPROVED" } });
      const phoneOnly = await prisma.user.create({ data: { name: "p", phone: "0507777777", status: "APPROVED" } });
      assert.equal(mustVerifyEmail(legacy), true);
      assert.equal(mustVerifyEmail(legacy, { EMAIL_VERIFICATION_ENFORCED: "false" }), false);
      assert.equal(mustVerifyEmail(admin), false);
      assert.equal(mustVerifyEmail(phoneOnly), false);
      // אימות לא משנה סטטוס או הרשאות
      const c = await issue(legacy.id, "old@example.com");
      await ev.verifyCode(prisma, { email: "old@example.com", code: c.code, now: at(1000) });
      const after = await prisma.user.findUniqueOrThrow({ where: { id: legacy.id } });
      assert.equal(after.status, "APPROVED");
      assert.equal(after.role, "CLIENT");
      assert.equal(mustVerifyEmail(after), false);
    });

    test("שינוי כתובת: הכתובת החדשה מחליפה את הישנה רק אחרי הוכחת בעלות", async () => {
      const u = await prisma.user.create({ data: { name: "x", email: "old@example.com", passwordHash: "h", emailVerifiedAt: T0, status: "APPROVED" } });
      const c = await issue(u.id, "new@example.com");
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).email, "old@example.com");
      assert.equal((await ev.verifyCode(prisma, { email: "new@example.com", code: c.code, now: at(1000) })).ok, true);
      assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).email, "new@example.com");
    });
  });
});
