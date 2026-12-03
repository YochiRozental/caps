import { test, mock, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { resetFormGuard } from "@/lib/form-guard";

let confirmCalls = 0;
mock.module("@/lib/prisma", { namedExports: { prisma: {} } });
mock.module("@/lib/password-reset", {
  namedExports: {
    INVALID_TOKEN_MESSAGE: "invalid",
    createPasswordReset: async () => null,
    purgeOldResetTokens: async () => {},
    resolveResetOrigin: () => "https://x.test",
    confirmPasswordReset: async () => {
      confirmCalls++;
      return { ok: false, error: "invalid_token", message: "invalid" };
    },
  },
});

const same = { "sec-fetch-site": "same-origin" };
const req = (path: string, body: unknown, headers: Record<string, string> = same, type = "application/json") =>
  new Request(`http://local.test/api/password-reset/${path}`, {
    method: "POST",
    headers: { "Content-Type": type, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

beforeEach(() => {
  resetFormGuard();
  confirmCalls = 0;
});

test("בקשת איפוס: מקור זר, תוכן שאינו JSON, אימייל לא תקין ושליחה מהירה מדי נדחים", async () => {
  const { POST } = await import("@/app/api/password-reset/request/route");
  const ok = { email: "a@example.com", startedAt: Date.now() - 10_000 };
  assert.equal((await POST(req("request", ok, { "sec-fetch-site": "cross-site" }))).status, 400);
  assert.equal((await POST(req("request", "email=a", same, "text/plain"))).status, 400);
  assert.equal((await POST(req("request", { ...ok, email: "nope" }))).status, 400);
  assert.equal((await POST(req("request", { ...ok, startedAt: Date.now() }))).status, 429);
});

test("בקשת איפוס: שדה פיתיון מקבל תשובת הצלחה אחידה בלי עבודה", async () => {
  const { POST } = await import("@/app/api/password-reset/request/route");
  const res = await POST(req("request", { email: "a@example.com", website: "spam", startedAt: Date.now() - 10_000 }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("אישור איפוס: מקור זר או טוקן בצורה לא תקינה נדחים לפני כל גישה לשירות; טוקן לא תקף מחזיר 400", async () => {
  const { POST } = await import("@/app/api/password-reset/confirm/route");
  assert.equal((await POST(req("confirm", { token: "x".repeat(43), newPassword: "Better-Pass-77x" }, { "sec-fetch-site": "cross-site" }))).status, 400);
  const short = await POST(req("confirm", { token: "abc", newPassword: "Better-Pass-77x" }));
  assert.equal(short.status, 400);
  assert.equal((await short.json()).error, "invalid");
  assert.equal(confirmCalls, 0);
  const res = await POST(req("confirm", { token: "x".repeat(43), newPassword: "Better-Pass-77x" }));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).code, "invalid_token");
});

test("בקשת איפוס: בלי SMTP מוחזר כשל מפורש (503) ולא הצלחה כוזבת, בלי תלות באימייל", async () => {
  const { POST } = await import("@/app/api/password-reset/request/route");
  const saved = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;
  try {
    const res = await POST(req("request", { email: "a@example.com", startedAt: Date.now() - 10_000 }));
    assert.equal(res.status, 503);
    assert.match((await res.json()).error, /בטלפון או בדוא"ל/);
  } finally {
    if (saved !== undefined) process.env.SMTP_HOST = saved;
  }
});
