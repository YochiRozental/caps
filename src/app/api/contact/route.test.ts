import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { POST } from "@/app/api/contact/route";
import { resetFormGuard } from "@/lib/form-guard";

const VALID = { name: "בדיקה", phone: "0501110001", email: "", message: "שלום", startedAt: Date.now() - 10_000 };

function req(body: unknown, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) {
  return new Request("http://local.test/api/contact", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(() => resetFormGuard());

test("יצירת קשר: כשל בשליחת המייל מחזיר שגיאה ברורה עם דרכי פנייה חלופיות, ולא הצלחה", async () => {
  const saved = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;
  try {
    const res = await POST(req(VALID));
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.ok, undefined);
    assert.match(data.error, /בטלפון או בדוא"ל/);
  } finally {
    if (saved !== undefined) process.env.SMTP_HOST = saved;
  }
});

test("יצירת קשר: בקשה ממקור אחר נדחית; בלי טלפון ואימייל נדחית", async () => {
  assert.equal((await POST(req(VALID, { "sec-fetch-site": "cross-site" }))).status, 400);
  assert.equal((await POST(req({ ...VALID, phone: "" }))).status, 400);
});

test("יצירת קשר: שליחה מהירה מדי נדחית; שדה פיתיון מקבל תשובת הצלחה בלי שליחה", async () => {
  assert.equal((await POST(req({ ...VALID, startedAt: Date.now() }))).status, 429);
  const res = await POST(req({ ...VALID, website: "spam" }));
  assert.equal(res.status, 200);
});
