import { test, mock, before, beforeEach } from "node:test";
import assert from "node:assert/strict";

// מסד מדומה בזיכרון: רק מה שהשירות משתמש בו. ההגבלה והאיפוס של מונה ההתחברות מוחלפים בגרסאות פשוטות
type Token = { id: string; tokenHash: string; userId: string; expiresAt: Date; usedAt: Date | null };
type User = { id: string; name: string; email: string | null; status: string; passwordHash: string | null; mustChangePassword: boolean; sessionVersion: number };

let users: User[] = [];
let tokens: Token[] = [];
let reserveAllowed = true;
let loginResets: string[] = [];
let seq = 0;

const db = {
  user: {
    findUnique: async ({ where }: { where: { email: string } }) => users.find((u) => u.email === where.email) ?? null,
    update: async ({ where, data }: { where: { id: string }; data: Omit<Partial<User>, "sessionVersion"> & { sessionVersion?: { increment: number } } }) => {
      const u = users.find((x) => x.id === where.id)!;
      const { sessionVersion, ...rest } = data;
      Object.assign(u, rest);
      if (sessionVersion) u.sessionVersion += sessionVersion.increment;
    },
  },
  passwordResetToken: {
    deleteMany: async () => ({ count: 0 }),
    updateMany: async ({ where, data }: { where: { id?: string; userId?: string; usedAt: null; expiresAt?: { gt: Date } }; data: { usedAt: Date } }) => {
      const hit = tokens.filter(
        (t) => (where.id ? t.id === where.id : true) && (where.userId ? t.userId === where.userId : true) && t.usedAt === null && (!where.expiresAt || t.expiresAt > where.expiresAt.gt),
      );
      hit.forEach((t) => (t.usedAt = data.usedAt));
      return { count: hit.length };
    },
    create: async ({ data }: { data: Omit<Token, "id" | "usedAt"> }) => {
      const t = { id: `t${++seq}`, usedAt: null, ...data };
      tokens.push(t);
      return t;
    },
    findUnique: async ({ where }: { where: { tokenHash: string } }) => {
      const t = tokens.find((x) => x.tokenHash === where.tokenHash);
      return t ? { ...t, user: users.find((u) => u.id === t.userId)! } : null;
    },
  },
  pinThrottle: { deleteMany: async () => ({ count: 0 }) },
  $transaction: async (arg: unknown) => (typeof arg === "function" ? (arg as (tx: unknown) => unknown)(db) : Promise.all(arg as Promise<unknown>[])),
};

let globalCalls = 0;
let globalAllowed = true;
mock.module("@/lib/db-rate-limit", {
  namedExports: {
    consumeWindowedQuota: async (_db: unknown, p: { scope: string }) => {
      if (p.scope === "RESET_ALL") {
        globalCalls++;
        return globalAllowed;
      }
      return p.scope === "RESET_EMAIL" ? reserveAllowed : true;
    },
  },
});
mock.module("@/lib/login-throttle", { namedExports: { recordLoginSuccess: async (_db: unknown, email: string) => void loginResets.push(email) } });

let svc: typeof import("@/lib/password-reset");
const NOW = new Date("2026-12-03T10:00:00Z");
const mkUser = (over: Partial<User> = {}): User => ({ id: "u1", name: "דנה", email: "dana@example.com", status: "APPROVED", passwordHash: "old", mustChangePassword: true, sessionVersion: 0, ...over });
const tokenFromLink = (link: string) => decodeURIComponent(link.split("#token=")[1]);

before(async () => {
  svc = await import("@/lib/password-reset");
});
beforeEach(() => {
  users = [mkUser()];
  tokens = [];
  reserveAllowed = true;
  globalCalls = 0;
  globalAllowed = true;
  loginResets = [];
});

test("איפוס: הטוקן אקראי, נשמר רק כ-hash, והקישור משתמש ב-fragment", async () => {
  const a = svc.generateResetToken();
  assert.notEqual(a, svc.generateResetToken());
  assert.ok(a.length >= 43);

  const mail = await svc.createPasswordReset(db as never, " Dana@Example.com ", "https://caps.co.il", NOW);
  assert.ok(mail);
  assert.equal(mail.to, "dana@example.com");
  assert.match(mail.link, /^https:\/\/caps\.co\.il\/reset-password#token=/);
  const raw = tokenFromLink(mail.link);
  assert.equal(tokens.length, 1);
  assert.notEqual(tokens[0].tokenHash, raw);
  assert.equal(tokens[0].tokenHash, svc.hashResetToken(raw));
  assert.equal(tokens[0].expiresAt.getTime() - NOW.getTime(), svc.RESET_TOKEN_TTL_MS);
});

test("בקשה: אימייל לא רשום, חשבון חסום וחריגת הגבלה לא מייצרים טוקן ולא מייל", async () => {
  assert.equal(await svc.createPasswordReset(db as never, "nobody@example.com", "https://x", NOW), null);
  users = [mkUser({ status: "BLOCKED" })];
  assert.equal(await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW), null);
  users = [mkUser()];
  reserveAllowed = false;
  assert.equal(await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW), null);
  assert.equal(tokens.length, 0);
});

test("בקשה חדשה מבטלת את הטוקן הקודם", async () => {
  const first = (await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW))!;
  const second = (await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW))!;
  const old = await svc.confirmPasswordReset(db as never, tokenFromLink(first.link), "Better-Pass-77x", NOW);
  assert.equal(old.ok, false);
  assert.equal((await svc.confirmPasswordReset(db as never, tokenFromLink(second.link), "Better-Pass-77x", NOW)).ok, true);
});

test("אישור: מחליף סיסמה, מנקה mustChangePassword, מאפס חסימת התחברות, והטוקן חד-פעמי", async () => {
  const mail = (await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW))!;
  const token = tokenFromLink(mail.link);
  const res = await svc.confirmPasswordReset(db as never, token, "Better-Pass-77x", NOW);
  assert.equal(res.ok, true);
  assert.notEqual(users[0].passwordHash, "old");
  assert.notEqual(users[0].passwordHash, "Better-Pass-77x");
  assert.equal(users[0].mustChangePassword, false);
  assert.equal(users[0].sessionVersion, 1, "איפוס מעלה את גרסת ה-Session ומבטל את כל ההתחברויות הקיימות");
  assert.deepEqual(loginResets, ["dana@example.com"]);

  const again = await svc.confirmPasswordReset(db as never, token, "Another-Pass-88y", NOW);
  assert.equal(again.ok, false);
});

test("אישור: טוקן שפג תוקפו, לא קיים או חשבון חסום נדחים עם אותה הודעה", async () => {
  const mail = (await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW))!;
  const token = tokenFromLink(mail.link);
  const late = new Date(NOW.getTime() + svc.RESET_TOKEN_TTL_MS + 1);
  const expired = await svc.confirmPasswordReset(db as never, token, "Better-Pass-77x", late);
  const unknown = await svc.confirmPasswordReset(db as never, "x".repeat(43), "Better-Pass-77x", NOW);
  assert.deepEqual(expired, { ok: false, error: "invalid_token", message: svc.INVALID_TOKEN_MESSAGE });
  assert.deepEqual(unknown, expired);
  users[0].status = "BLOCKED";
  assert.equal((await svc.confirmPasswordReset(db as never, token, "Better-Pass-77x", NOW)).ok, false);
  assert.equal(users[0].passwordHash, "old");
});

test("אישור: סיסמה שלא עומדת במדיניות נדחית ואינה צורכת את הטוקן", async () => {
  const mail = (await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW))!;
  const token = tokenFromLink(mail.link);
  const weak = await svc.confirmPasswordReset(db as never, token, "12345678", NOW);
  assert.equal(weak.ok, false);
  assert.equal(weak.ok === false && weak.error, "policy");
  assert.equal(tokens[0].usedAt, null);
  assert.equal((await svc.confirmPasswordReset(db as never, token, "Better-Pass-77x", NOW)).ok, true);
});

test("אישור: שתי בקשות מקבילות עם אותו טוקן - רק אחת מצליחה", async () => {
  const mail = (await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW))!;
  const token = tokenFromLink(mail.link);
  const results = await Promise.all([
    svc.confirmPasswordReset(db as never, token, "Better-Pass-77x", NOW),
    svc.confirmPasswordReset(db as never, token, "Better-Pass-88y", NOW),
  ]);
  assert.equal(results.filter((r) => r.ok).length, 1);
});

test("כתובת הקישור: מקור מוגדר, Production, או מקור הבקשה בפיתוח - לעולם לא כותרת Host", () => {
  assert.equal(svc.resolveResetOrigin("http://evil.test/x", { NODE_ENV: "production", SITE_URL: "https://wrong.example" } as never), "https://caps.co.il");
  assert.equal(svc.resolveResetOrigin("http://evil.test/x", { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps.onrender.com" } as never), "https://caps.co.il");
  assert.equal(svc.resolveResetOrigin("http://localhost:3000/x", { NODE_ENV: "development" } as never), "http://localhost:3000");
  assert.equal(
    svc.resolveResetOrigin("http://localhost:10000/x", { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com" } as never),
    "https://caps-staging-ppb1.onrender.com",
  );
});

test("עיבוד בקשה: כשל SMTP אינו זורק, מנוסה פעם נוספת, והטוקן נשאר לבקשה חוזרת", async () => {
  let calls = 0;
  const failing = async () => {
    calls++;
    throw new Error("connect ETIMEDOUT");
  };
  const out = await svc.processResetRequest(db as never, { email: "dana@example.com", origin: "https://x", send: failing, retryDelayMs: 0, now: NOW });
  assert.equal(out, "send_failed");
  assert.equal(calls, 2);
  assert.equal(tokens.length, 1);
});

test("עיבוד בקשה: הצלחה בניסיון שני נחשבת הצלחה; אימייל לא רשום לא שולח כלום", async () => {
  let calls = 0;
  const flaky = async () => {
    if (++calls === 1) throw new Error("temporary");
  };
  assert.equal(await svc.processResetRequest(db as never, { email: "dana@example.com", origin: "https://x", send: flaky, retryDelayMs: 0, now: NOW }), "sent");
  assert.equal(calls, 2);
  calls = 0;
  const never = async () => void calls++;
  assert.equal(await svc.processResetRequest(db as never, { email: "nobody@example.com", origin: "https://x", send: never, now: NOW }), "skipped");
  assert.equal(calls, 0);
});

test("עיבוד בקשה: כשל במסד אינו זורק", async () => {
  const broken = { ...db, user: { findUnique: async () => { throw new Error("db down"); } } };
  assert.equal(await svc.processResetRequest(broken as never, { email: "dana@example.com", origin: "https://x", send: async () => {}, now: NOW }), "error");
});

test("תקרה כללית: לא נצרכת על אימייל לא רשום או חסום, ונצרכת רק כשמייל עומד להישלח; מיצוי שלה לא יוצר טוקן", async () => {
  await svc.createPasswordReset(db as never, "nobody@example.com", "https://x", NOW);
  users = [mkUser({ status: "BLOCKED" })];
  await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW);
  assert.equal(globalCalls, 0, "תוקף עם כתובות לא רשומות לא מצרך את התקרה הכללית");
  users = [mkUser()];
  assert.ok(await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW));
  assert.equal(globalCalls, 1);
  globalAllowed = false;
  tokens = [];
  assert.equal(await svc.createPasswordReset(db as never, "dana@example.com", "https://x", NOW), null);
  assert.equal(tokens.length, 0);
});
