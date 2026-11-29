import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { checkPublicForm, FORM_MIN_FILL_MS, FORM_RATE_LIMIT, resetFormGuard } from "@/lib/form-guard";

const req = (ip = "1.2.3.4") => new Request("http://local.test/x", { headers: { "x-forwarded-for": ip } });
const NOW = 1_000_000_000;
const ok = { form: "contact", startedAt: NOW - FORM_MIN_FILL_MS - 1 };

beforeEach(() => resetFormGuard());

test("שדה פיתיון מסומן כבוט", () => {
  assert.deepEqual(checkPublicForm(req(), { ...ok, honeypot: "x" }, NOW), { ok: false, bot: true });
});

test("שליחה מהירה מדי או בלי רגע פתיחה נדחית", () => {
  for (const startedAt of [NOW - 100, undefined, "abc"]) {
    const r = checkPublicForm(req(), { form: "contact", startedAt }, NOW);
    assert.equal(r.ok, false);
    assert.ok(!r.ok && !r.bot && r.status === 429);
  }
});

test("הגבלת קצב לפי IP ולפי טופס, ומתאפסת אחרי החלון", () => {
  for (let i = 0; i < FORM_RATE_LIMIT.max; i++) assert.equal(checkPublicForm(req(), ok, NOW).ok, true);
  assert.equal(checkPublicForm(req(), ok, NOW).ok, false);
  assert.equal(checkPublicForm(req("5.6.7.8"), ok, NOW).ok, true, "IP אחר");
  assert.equal(checkPublicForm(req(), { ...ok, form: "cancel-request" }, NOW).ok, true, "טופס אחר");
  const later = NOW + FORM_RATE_LIMIT.windowMs + 1;
  assert.equal(checkPublicForm(req(), { ...ok, startedAt: later - FORM_MIN_FILL_MS - 1 }, later).ok, true);
});
