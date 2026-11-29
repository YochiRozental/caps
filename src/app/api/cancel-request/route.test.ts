import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { POST } from "@/app/api/cancel-request/route";
import { resetFormGuard } from "@/lib/form-guard";

beforeEach(() => resetFormGuard());

const VALID = { name: "דני לוי", phone: "0501110001", email: "", transactionType: "הזמנת חדר", details: "הזמנה ל-1.12 בשעה 10:00", reason: "", startedAt: Date.now() - 10_000 };

function req(body: unknown, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) {
  return new Request("http://local.test/api/cancel-request", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

test("ביטול עסקה: בקשה ממקור אחר נדחית", async () => {
  assert.equal((await POST(req(VALID, { "sec-fetch-site": "cross-site" }))).status, 400);
});

test("ביטול עסקה: חסרים שם, טלפון, סוג או פרטי עסקה - נדחה", async () => {
  for (const k of ["name", "phone", "transactionType", "details"] as const) {
    const body: Record<string, unknown> = { ...VALID };
    delete body[k];
    assert.equal((await POST(req(body))).status, 400, k);
  }
  assert.equal((await POST(req({ ...VALID, transactionType: "משהו אחר" }))).status, 400);
});

test("ביטול עסקה: שדה פיתיון מוחזר כהצלחה בלי שליחה", async () => {
  const res = await POST(req({ ...VALID, website: "spam" }));
  assert.equal(res.status, 200);
  assert.match((await res.json()).reference, /^C-\d{8}-[0-9A-F]{6}$/);
});

test("ביטול עסקה: כשהדואר אינו מוגדר הפונה מקבל שגיאה ברורה (הבקשה לא נבלעת)", async () => {
  const saved = process.env.SMTP_HOST;
  delete process.env.SMTP_HOST;
  try {
    const res = await POST(req(VALID));
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.match(data.error, /בטלפון/);
    assert.equal(data.reference, undefined, "אין מספר פנייה כשהשליחה נכשלה");
  } finally {
    if (saved !== undefined) process.env.SMTP_HOST = saved;
  }
});

test("ביטול עסקה: שליחה מהירה מדי נדחית ואינה מחזירה מספר פנייה", async () => {
  const res = await POST(req({ ...VALID, startedAt: Date.now() }));
  assert.equal(res.status, 429);
  assert.equal((await res.json()).reference, undefined);
});
