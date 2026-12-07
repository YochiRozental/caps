import { test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";
import type { EmailMessage } from "@/lib/email";
import {
  buildNewUserAlert,
  explainNewUserAlertRecipient,
  formatIsraelDateTime,
  NEW_USER_ALERT_SUBJECT,
  notifyNewUserPending,
  resolveNewUserAlertRecipient,
  retryPendingNewUserAlerts,
} from "@/lib/new-user-alert";

/**
 * התראת "משתמש חדש ממתין לאישור": נמען לפי סביבה (Staging לעולם לא לכתובת העסק), תוכן ללא מידע רגיש, שליחה חד-פעמית גם בקריאות
 * מקבילות וחוזרות, וכשל שליחה שאינו זורק ונשמר לניסיון חוזר. שום מייל אמיתי לא נשלח: send מוזרק.
 */

type UserRow = { name: string; email: string | null; phone: string | null; createdAt: Date; status: string; role: string };

/** KV וטבלת משתמשים בזיכרון, עם אותה סמנטיקה של createMany+skipDuplicates כמו PostgreSQL */
function memDb(users: Record<string, UserRow>) {
  const rows = new Map<string, { key: string; data: unknown; createdAt: Date }>();
  const db = {
    mockProviderRecord: {
      createMany: async ({ data }: { data: { key: string; data: unknown }[] }) => {
        let count = 0;
        for (const r of data) {
          if (rows.has(r.key)) continue;
          rows.set(r.key, { ...r, createdAt: new Date() });
          count++;
        }
        return { count };
      },
      findUnique: async ({ where }: { where: { key: string } }) => rows.get(where.key) ?? null,
      findMany: async ({ where }: { where: { key: { startsWith: string } } }) => [...rows.values()].filter((r) => r.key.startsWith(where.key.startsWith)),
      update: async ({ where, data }: { where: { key: string }; data: { data: unknown } }) => {
        const r = rows.get(where.key);
        if (!r) throw new Error("not found");
        r.data = data.data;
        return r;
      },
      deleteMany: async ({ where }: { where: { key: string } }) => ({ count: rows.delete(where.key) ? 1 : 0 }),
    },
    user: { findUnique: async ({ where }: { where: { id: string } }) => users[where.id] ?? null },
  };
  return { db: db as unknown as Pick<PrismaClient, "mockProviderRecord" | "user">, rows };
}

const CREATED = new Date("2026-12-07T10:05:00Z"); // 12:05 בשעון ישראל (חורף, UTC+2)
const NOW = new Date("2026-12-07T10:06:00Z");
const PENDING_USER: UserRow = { name: "דני לוי", email: "dani@example.test", phone: "0501110001", createdAt: CREATED, status: "PENDING", role: "CLIENT" };
const PROD = { NODE_ENV: "production" };
const STAGING = { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com", NEW_USER_ALERT_EMAIL: "qa@example.test", EMAIL_STAGING_ALLOWLIST: "qa@example.test" };
const URL_ = "https://caps.co.il/api/register";

function recorder(fail?: () => boolean) {
  const sent: EmailMessage[] = [];
  const send = async (m: EmailMessage) => {
    if (fail?.()) throw new Error("resend_503");
    sent.push(m);
  };
  return { sent, send };
}

test("נמען: Production ברירת מחדל newusers@caps.co.il, עם NEW_USER_ALERT_EMAIL מוגדר - הוא גובר, ובלי תלות ב-PAYMENT_ALERT_EMAIL", () => {
  assert.equal(resolveNewUserAlertRecipient({ ...PROD, PAYMENT_ALERT_EMAIL: "pay@caps.co.il" }), "newusers@caps.co.il");
  assert.equal(resolveNewUserAlertRecipient({ ...PROD, NEW_USER_ALERT_EMAIL: " other@caps.co.il " }), "other@caps.co.il");
});

test("נמען: Staging/פיתוח - רק כתובת מפורשת שנמצאת גם ב-EMAIL_STAGING_ALLOWLIST; אין ברירת מחדל", () => {
  const host = { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com" };
  // אין ברירת מחדל: בלי NEW_USER_ALERT_EMAIL לא נשלח כלום (גם אם יש allowlist)
  assert.equal(resolveNewUserAlertRecipient(host), null);
  assert.equal(resolveNewUserAlertRecipient({ ...host, EMAIL_STAGING_ALLOWLIST: "newusers@caps.co.il" }), null);
  assert.equal(resolveNewUserAlertRecipient({}), null);
  // כתובת העסק מותרת כשהיא מוגדרת במפורש וגם ברשימה (בלי חסימת דומיין)
  const biz = { ...host, NEW_USER_ALERT_EMAIL: "newusers@caps.co.il", EMAIL_STAGING_ALLOWLIST: "newusers@caps.co.il" };
  assert.equal(resolveNewUserAlertRecipient(biz), "newusers@caps.co.il");
  assert.equal(resolveNewUserAlertRecipient({ ...biz, NEW_USER_ALERT_EMAIL: "הקפסולה <NewUsers@Caps.co.il>" }), "הקפסולה <NewUsers@Caps.co.il>");
  assert.equal(resolveNewUserAlertRecipient({ ...biz, EMAIL_STAGING_ALLOWLIST: "a@x.test, @caps.co.il" }), "newusers@caps.co.il");
  // מוגדרת אך לא ברשימה: נדחית (כולל info@, שאינו מותר אוטומטית כאן)
  assert.equal(resolveNewUserAlertRecipient({ ...biz, EMAIL_STAGING_ALLOWLIST: "" }), null);
  assert.equal(resolveNewUserAlertRecipient({ ...biz, EMAIL_STAGING_ALLOWLIST: "other@caps.co.il" }), null);
  assert.equal(resolveNewUserAlertRecipient({ ...biz, NEW_USER_ALERT_EMAIL: "info@caps.co.il" }), null);
  assert.equal(resolveNewUserAlertRecipient({ ...STAGING, EMAIL_STAGING_ALLOWLIST: "someone-else@example.test" }), null);
  assert.equal(resolveNewUserAlertRecipient(STAGING), "qa@example.test");
});

test("תוכן: כותרת, שם, מייל, טלפון, שעון ישראל, הודעת המתנה וכפתור לניהול משתמשים, בלי מידע רגיש", () => {
  const mail = buildNewUserAlert({
    user: { ...PENDING_USER, idNumber: "123456782", passwordHash: "$2b$secret" } as never,
    origin: "https://caps.co.il",
  });
  assert.equal(mail.subject, "הקפסולה | משתמש חדש ממתין לאישור");
  assert.equal(mail.subject, NEW_USER_ALERT_SUBJECT);
  for (const part of ["דני לוי", "dani@example.test", "0501110001", "12:05", "07.12.2026", "שעון ישראל", "ממתין לאישור מנהל"]) {
    assert.ok(mail.text.includes(part) || mail.text.includes(part.replace(/\./g, "/")), `חסר בטקסט: ${part}`);
  }
  assert.ok(mail.text.includes("https://caps.co.il/admin/users"));
  assert.ok(mail.html!.includes('href="https://caps.co.il/admin/users"'));
  assert.ok(mail.html!.includes('dir="rtl"') && mail.html!.includes('lang="he"'));
  assert.ok(mail.html!.includes("מעבר לניהול משתמשים"));
  for (const secret of ["123456782", "secret", "ת\"ז", "סיסמה:"]) {
    assert.ok(!mail.text.includes(secret) && !mail.html!.includes(secret), `דליפה: ${secret}`);
  }
  // שורות מזויפות בשם (הזרקת שורה חדשה) לא יוצרות שדות נוספים
  const evil = buildNewUserAlert({ user: { ...PENDING_USER, name: "x\nטלפון: 0000" }, origin: "https://caps.co.il" });
  assert.equal(evil.text.split("\n").filter((l) => l.startsWith("מספר טלפון:")).length, 1);
});

test("תוכן: Staging מסומן בכותרת, והכפתור מצביע לסביבה ולא ל-Production", () => {
  const mail = buildNewUserAlert({ user: PENDING_USER, origin: "https://caps-staging-ppb1.onrender.com", subjectTag: "[Staging] " });
  assert.equal(mail.subject, "[Staging] הקפסולה | משתמש חדש ממתין לאישור");
  assert.ok(mail.html!.includes("https://caps-staging-ppb1.onrender.com/admin/users"));
  assert.ok(!mail.html!.includes("https://caps.co.il"));
});

test("שעון ישראל: קיץ וחורף", () => {
  assert.match(formatIsraelDateTime(new Date("2026-12-07T10:05:00Z")), /12:05/);
  assert.match(formatIsraelDateTime(new Date("2026-07-07T10:05:00Z")), /13:05/);
});

test("נשלחת פעם אחת בלבד: קריאות מקבילות וקריאות חוזרות (התחברות / השלמת פרטים חוזרת)", async () => {
  const { db } = memDb({ u1: PENDING_USER });
  const { sent, send } = recorder();
  const args = { userId: "u1", requestUrl: URL_, now: NOW, db, send, env: PROD };
  const results = await Promise.all([1, 2, 3, 4, 5].map(() => notifyNewUserPending(args)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "newusers@caps.co.il");
  assert.equal(sent[0].idempotencyKey, "new-user-alert-u1");
  assert.equal(await notifyNewUserPending(args), false);
  assert.equal(await notifyNewUserPending({ ...args, now: new Date(NOW.getTime() + 3 * 3600_000) }), false);
  assert.equal(await retryPendingNewUserAlerts({ db, send, env: PROD, now: new Date(NOW.getTime() + 3 * 3600_000) }), 0);
  assert.equal(sent.length, 1);
});

test("כשל שליחה: לא זורק, נשמר כממתין, לא נשלח שוב באותו חלון, ו-cron משלים בחלון הבא פעם אחת", async () => {
  const { db, rows } = memDb({ u1: PENDING_USER });
  let failing = true;
  const { sent, send } = recorder(() => failing);
  const args = { userId: "u1", requestUrl: URL_, now: NOW, db, send, env: PROD };
  const logs: string[] = [];
  const origError = console.error;
  console.error = (...a: unknown[]) => void logs.push(a.join(" "));
  try {
    assert.equal(await notifyNewUserPending(args), false);
    assert.ok(rows.has("new-user-alert:pending:u1"));
    assert.ok(!rows.has("new-user-alert:sent:u1"));
    assert.ok(logs.some((l) => l.includes("[new-user-alert] send failed") && l.includes("resend_503")));
    // הלוג אינו כולל כתובות או שמות
    assert.ok(logs.every((l) => !l.includes("dani@example.test") && !l.includes("דני")));
    // באותו חלון: אין ניסיון נוסף (גם לא מ-cron)
    failing = false;
    assert.equal(await retryPendingNewUserAlerts({ db, send, env: PROD, now: NOW }), 0);
    // חלון הבא: נשלח
    const later = new Date(NOW.getTime() + 11 * 60_000);
    assert.equal(await retryPendingNewUserAlerts({ db, send, env: PROD, now: later }), 1);
    assert.equal(sent.length, 1);
    assert.ok(rows.has("new-user-alert:sent:u1"));
    assert.ok(!rows.has("new-user-alert:pending:u1"));
    assert.equal(await retryPendingNewUserAlerts({ db, send, env: PROD, now: new Date(later.getTime() + 11 * 60_000) }), 0);
    assert.equal(sent.length, 1);
  } finally {
    console.error = origError;
  }
});

test("ספק מייל לא מוגדר או כשל במסד: אין חריגה לקורא", async () => {
  const { db } = memDb({ u1: PENDING_USER });
  const origError = console.error;
  console.error = () => {};
  try {
    const out = await notifyNewUserPending({ userId: "u1", requestUrl: URL_, now: NOW, db, env: PROD, send: async () => { throw new Error("email_not_configured"); } });
    assert.equal(out, false);
    const brokenDb = { mockProviderRecord: { findUnique: async () => { throw new Error("db down"); } } } as never;
    assert.equal(await notifyNewUserPending({ userId: "u1", requestUrl: URL_, now: NOW, db: brokenDb, env: PROD, send: async () => {} }), false);
  } finally {
    console.error = origError;
  }
});

test("Staging ללא כתובת בדיקה: לא נשלח ולא נשמרת התראה ממתינה; עם כתובת בדיקה: נשלח אליה בלבד, עם תג Staging וכפתור לסביבה", async () => {
  const { db, rows } = memDb({ u1: PENDING_USER });
  const { sent, send } = recorder();
  const warn = console.warn;
  console.warn = () => {};
  try {
    const noRecipient = { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com" };
    assert.equal(await notifyNewUserPending({ userId: "u1", requestUrl: "https://caps-staging-ppb1.onrender.com/x", now: NOW, db, send, env: noRecipient }), false);
    assert.equal(sent.length, 0);
    assert.equal(rows.size, 0);
  } finally {
    console.warn = warn;
  }
  assert.equal(await notifyNewUserPending({ userId: "u1", requestUrl: "https://caps-staging-ppb1.onrender.com/x", now: NOW, db, send, env: STAGING }), true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "qa@example.test");
  assert.ok(sent[0].subject.startsWith("[Staging] "));
  assert.ok(sent[0].html!.includes("https://caps-staging-ppb1.onrender.com/admin/users"));
});

test("משתמש שכבר אושר, נחסם או נמחק עד לשליחה: לא נשלח מייל, וההתראה נסגרת", async () => {
  const { db, rows } = memDb({ approved: { ...PENDING_USER, status: "APPROVED" } });
  const { sent, send } = recorder();
  assert.equal(await notifyNewUserPending({ userId: "approved", requestUrl: URL_, now: NOW, db, send, env: PROD }), false);
  assert.equal(await notifyNewUserPending({ userId: "missing", requestUrl: URL_, now: NOW, db, send, env: PROD }), false);
  assert.equal(sent.length, 0);
  assert.ok(!rows.has("new-user-alert:pending:approved"));
});

test("סיבת דחיית הנמען: לא מוגדר לעומת לא ברשימה, ובלי חשיפת הערך; ההתראה נרשמת בלוג עם הסיבה ו-messageId בהצלחה", async () => {
  assert.deepEqual(explainNewUserAlertRecipient({ NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com" }), { recipient: null, reason: "unset" });
  assert.deepEqual(explainNewUserAlertRecipient({ ...STAGING, EMAIL_STAGING_ALLOWLIST: "x@example.test" }), { recipient: null, reason: "not_in_allowlist" });
  const { db } = memDb({ u1: PENDING_USER });
  const lines: string[] = [];
  const warn = console.warn;
  const log = console.log;
  console.warn = (...a: unknown[]) => void lines.push(a.join(" "));
  console.log = (...a: unknown[]) => void lines.push(a.join(" "));
  try {
    await notifyNewUserPending({ userId: "u1", requestUrl: URL_, now: NOW, db, send: async () => ({}), env: { ...STAGING, EMAIL_STAGING_ALLOWLIST: "x@example.test" } });
    assert.ok(lines.some((l) => l.includes("reason=not_in_allowlist")));
    assert.ok(lines.every((l) => !l.includes("qa@example.test")));
    lines.length = 0;
    await notifyNewUserPending({ userId: "u1", requestUrl: URL_, now: NOW, db, send: async () => ({ messageId: "re_123" }), env: STAGING });
    assert.ok(lines.some((l) => l.includes("sent messageId=re_123 toDomain=example.test")));
    assert.ok(lines.every((l) => !l.includes("qa@example.test")));
  } finally {
    console.warn = warn;
    console.log = log;
  }
});
