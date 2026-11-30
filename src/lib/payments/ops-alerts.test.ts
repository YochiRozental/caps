import { test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";
import { InMemoryMockStore } from "@/lib/payments/mock-store";
import { MakeGrowPaymentProvider } from "@/lib/payments/make-provider";
import { ALERT_RETRY_MS } from "@/lib/payments/anomalies";
import { buildOpsAlert, retryPendingOpsAlerts, sendOpsAlertOnce } from "@/lib/payments/ops-alerts";

/**
 * התראות תפעוליות למנהל (קישור שהוחלף ושולם, הנחת התנסות כפולה, קישור במצב לא ידוע): נשלחות פעם אחת בלבד לכל
 * (סוג, תשלום), גם בקריאות מקבילות; כשל שליחה נשמר לניסיון חוזר ולא נשלח שוב באותו חלון; ובלי פרטי לקוח.
 * שום מייל אמיתי לא נשלח: send מוזרק.
 */

/** טבלת KV בזיכרון, עם אותה סמנטיקה של createMany+skipDuplicates כמו PostgreSQL */
function memDb() {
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
  };
  return { db: db as unknown as Pick<PrismaClient, "mockProviderRecord">, rows };
}

const NOW = new Date("2026-12-01T10:00:00Z");

test("נשלחת פעם אחת בלבד, גם בקריאות מקבילות ובקריאות חוזרות", async () => {
  const { db } = memDb();
  const sent: { subject: string; text: string }[] = [];
  const send = async (a: { subject: string; text: string }) => {
    sent.push(a);
  };
  const results = await Promise.all(
    Array.from({ length: 5 }, () => sendOpsAlertOnce({ kind: "SUPERSEDED_PAID", paymentId: "pay1", environment: "sandbox", amountAgorot: 22500, now: NOW, db, send }))
  );
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(sent.length, 1);
  await sendOpsAlertOnce({ kind: "SUPERSEDED_PAID", paymentId: "pay1", environment: "sandbox", now: new Date(NOW.getTime() + 10 * ALERT_RETRY_MS), db, send });
  assert.equal(await retryPendingOpsAlerts({ now: new Date(NOW.getTime() + 20 * ALERT_RETRY_MS), db, send }), 0);
  assert.equal(sent.length, 1);
  // סוג אחר או תשלום אחר = התראה נפרדת
  await sendOpsAlertOnce({ kind: "SUPERSEDED_PAID_DOUBLE_TRIAL", paymentId: "pay1", environment: "sandbox", now: NOW, db, send });
  await sendOpsAlertOnce({ kind: "SUPERSEDED_PAID", paymentId: "pay2", environment: "sandbox", now: NOW, db, send });
  assert.equal(sent.length, 3);
});

test("כשל שליחה (אין SMTP): נשמרת לניסיון חוזר, לא נשלחת שוב באותו חלון, ונשלחת פעם אחת אחרי החלון", async () => {
  const { db, rows } = memDb();
  let fail = true;
  let attempts = 0;
  const send = async () => {
    attempts++;
    if (fail) throw new Error("smtp_not_configured");
  };
  assert.equal(await sendOpsAlertOnce({ kind: "LINK_UNKNOWN", paymentId: "p9", environment: "sandbox", now: NOW, db, send }), false);
  assert.ok(rows.has("ops-alert:pending:LINK_UNKNOWN:p9"));
  // אותו חלון: אין ניסיון נוסף
  assert.equal(await retryPendingOpsAlerts({ now: new Date(NOW.getTime() + 1000), db, send }), 0);
  assert.equal(attempts, 1);
  // אחרי החלון: ניסיון אחד, מצליח, וההתראה כבר לא ממתינה
  fail = false;
  assert.equal(await retryPendingOpsAlerts({ now: new Date(NOW.getTime() + ALERT_RETRY_MS + 1), db, send }), 1);
  assert.equal(attempts, 2);
  assert.ok(!rows.has("ops-alert:pending:LINK_UNKNOWN:p9"));
  assert.equal(await retryPendingOpsAlerts({ now: new Date(NOW.getTime() + 5 * ALERT_RETRY_MS), db, send }), 0);
  assert.equal(attempts, 2);
});

test("תוכן ההתראה: מזהים וסכום בלבד, סימון סביבת בדיקות, בלי פרטי לקוח", () => {
  const a = buildOpsAlert({ kind: "SUPERSEDED_PAID", paymentId: "pay1", environment: "sandbox", amountAgorot: 30000, relatedPaymentIds: ["pay2"], now: NOW });
  assert.match(a.subject, /^\[Sandbox\/Staging\] /);
  assert.match(a.text, /pay1/);
  assert.match(a.text, /300\.00 ₪/);
  assert.match(a.text, /pay2/);
  assert.doesNotMatch(a.text, /@|05\d{8}|token|card/i);
  assert.doesNotMatch(buildOpsAlert({ kind: "LINK_UNKNOWN", paymentId: "x", environment: "live", now: NOW }).subject, /Sandbox/);
});

test("Make: מצב בקשת יצירת הקישור נקרא בלי פנייה לרשת; בקשה שנשלחה בלי תשובה = unknown (לא יוצרים קישור נוסף)", async () => {
  const store = new InMemoryMockStore();
  let calls = 0;
  let mode: "ok" | "timeout" = "timeout";
  const fetchImpl = (async () => {
    calls++;
    if (mode === "timeout") throw new Error("timeout");
    return new Response(JSON.stringify({ url: "https://sandbox.grow.link/x1", processId: "L1", processToken: "T1" }), { status: 200 });
  }) as unknown as typeof fetch;
  const db = { user: { findUnique: async () => ({ name: "דנה כהן", phone: "0501234567", email: null }) } } as unknown as PrismaClient;
  const p = new MakeGrowPaymentProvider({
    webhookUrl: "https://hook.eu1.make.com/c",
    apiKey: "k".repeat(32),
    environment: "sandbox",
    allowedCheckoutHosts: ["grow.link"],
    verify: { webhookUrl: "https://hook.eu1.make.com/v", apiKey: "v".repeat(32) },
    returnBaseUrl: "https://caps-staging-ppb1.onrender.com",
    db,
    store,
    fetchImpl,
    timeoutMs: 200,
  });
  const input = { amountAgorot: 30000, currency: "ILS" as const, description: "x", idempotencyKey: "package:u1:aaaaaaaa", customerRef: "u1", metadata: { packageHours: "5" } };
  assert.equal(await p.getCreateRequestState(input.idempotencyKey), "none");
  await assert.rejects(() => p.createPaymentRequest(input));
  assert.equal(await p.getCreateRequestState(input.idempotencyKey), "unknown");
  // ניסיון חוזר לאותה רכישה אינו שולח בקשה נוספת ל-Make
  mode = "ok";
  await assert.rejects(() => p.createPaymentRequest(input));
  assert.equal(calls, 1);
  // בקשה תקינה (מפתח אחר): done, והקישור זמין בלי רשת
  const other = { ...input, idempotencyKey: "package:u1:bbbbbbbb" };
  const created = await p.createPaymentRequest(other);
  assert.equal(await p.getCreateRequestState(other.idempotencyKey), "done");
  assert.equal((await p.findExistingPaymentRequest(other.idempotencyKey))?.checkoutUrl, created.checkoutUrl);
  assert.equal(calls, 2);
});
