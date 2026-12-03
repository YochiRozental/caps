import { test } from "node:test";
import assert from "node:assert/strict";
import { assertRecipientAllowed, emailProvider, isEmailConfigured, sendEmail } from "@/lib/email";

const KEY = "re_SECRET_key_123";
const STAGING = { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com", EMAIL_PROVIDER: "resend", RESEND_API_KEY: KEY };
const PROD = { NODE_ENV: "production", EMAIL_PROVIDER: "resend", RESEND_API_KEY: KEY };
const MSG = { to: "dana@example.com", subject: "נושא\r\nBcc: x", text: "גוף", idempotencyKey: "k1" };

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: Array<Response | Error>) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = responses.shift()!;
    if (next instanceof Error) throw next;
    return next;
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test("ספק: ברירת מחדל SMTP (תאימות), resend לפי EMAIL_PROVIDER, ערך לא מוכר נכשל סגור", () => {
  assert.equal(emailProvider({}), "smtp");
  assert.equal(emailProvider({ EMAIL_PROVIDER: " Resend " }), "resend");
  assert.equal(emailProvider({ EMAIL_PROVIDER: "sendgrid" }), null);
  assert.equal(isEmailConfigured({ EMAIL_PROVIDER: "sendgrid", SMTP_HOST: "h", SMTP_USER: "u", SMTP_PASS: "p", SMTP_FROM: "f" }), false);
  assert.equal(isEmailConfigured({ SMTP_HOST: "h", SMTP_USER: "u", SMTP_PASS: "p", SMTP_FROM: "f" }), true);
  assert.equal(isEmailConfigured({ EMAIL_PROVIDER: "resend" }), false);
  assert.equal(isEmailConfigured({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: KEY }), true);
});

test("Resend: בקשת HTTPS עם מפתח, Idempotency-Key, שולח הקפסולה, Reply-To ונושא בשורה אחת", async () => {
  const { fn, calls } = fakeFetch([json(200, { id: "msg_1" })]);
  const out = await sendEmail(MSG, { ...PROD }, fn);
  assert.equal(out.messageId, "msg_1");
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  const headers = calls[0].init.headers as Record<string, string>;
  assert.equal(headers.Authorization, `Bearer ${KEY}`);
  assert.equal(headers["Idempotency-Key"], "k1");
  const body = JSON.parse(calls[0].init.body as string);
  assert.equal(body.from, "הקפסולה <noreply@mail.caps.co.il>");
  assert.equal(body.reply_to, "info@caps.co.il");
  assert.deepEqual(body.to, ["dana@example.com"]);
  assert.ok(!/[\r\n]/.test(body.subject));
  const custom = fakeFetch([json(200, { id: "m" })]);
  await sendEmail(MSG, { ...PROD, EMAIL_FROM: "הקפסולה <x@mail.caps.co.il>" }, custom.fn);
  assert.equal(JSON.parse(custom.calls[0].init.body as string).from, "הקפסולה <x@mail.caps.co.il>");
});

test("Resend: ניסיון חוזר על 5xx/429/רשת עם אותו Idempotency-Key; על 4xx אין ניסיון חוזר", async () => {
  const a = fakeFetch([json(500, { name: "internal_server_error" }), json(200, { id: "ok" })]);
  assert.equal((await sendEmail(MSG, PROD, a.fn)).messageId, "ok");
  assert.equal(a.calls.length, 2);
  assert.equal((a.calls[1].init.headers as Record<string, string>)["Idempotency-Key"], "k1");

  const b = fakeFetch([new Error("socket hang up"), json(200, { id: "ok2" })]);
  assert.equal((await sendEmail(MSG, PROD, b.fn)).messageId, "ok2");

  const c = fakeFetch([json(422, { name: "validation_error", message: "dana@example.com is invalid" })]);
  await assert.rejects(sendEmail(MSG, PROD, c.fn), (e: Error) => e.message === "resend_422_validation_error");
  assert.equal(c.calls.length, 1);
});

test("Resend: שגיאות לא חושפות מפתח, כתובת או גוף; timeout מוחזר כקוד קצר", async () => {
  const t = new Error("The operation was aborted due to timeout");
  t.name = "TimeoutError";
  const f = fakeFetch([t, t]);
  await assert.rejects(sendEmail({ ...MSG, text: "https://caps.co.il/reset-password#token=SECRET" }, PROD, f.fn), (e: Error) => {
    assert.equal(e.message, "resend_timeout");
    assert.ok(![KEY, "SECRET", "dana@example.com"].some((s) => e.message.includes(s)));
    return true;
  });
  assert.ok(f.calls[0].init.signal, "לכל בקשה יש timeout");
});

test("Staging: שליחה רק לתיבת המערכת ולרשימת EMAIL_STAGING_ALLOWLIST; לקוח אמיתי נחסם לפני כל בקשת רשת", async () => {
  const f = fakeFetch([]);
  await assert.rejects(sendEmail(MSG, STAGING, f.fn), (e: Error) => e.message === "recipient_not_allowed");
  assert.equal(f.calls.length, 0);
  assert.doesNotThrow(() => assertRecipientAllowed("info@caps.co.il", STAGING));
  assert.doesNotThrow(() => assertRecipientAllowed('"X" <INFO@caps.co.il>', STAGING));
  assert.doesNotThrow(() => assertRecipientAllowed("me@test.com", { ...STAGING, EMAIL_STAGING_ALLOWLIST: "me@test.com, @team.co.il" }));
  assert.doesNotThrow(() => assertRecipientAllowed("a@team.co.il", { ...STAGING, EMAIL_STAGING_ALLOWLIST: "@team.co.il" }));
  assert.throws(() => assertRecipientAllowed("evil@team.co.il.attacker.com", { ...STAGING, EMAIL_STAGING_ALLOWLIST: "@team.co.il" }));
  assert.throws(() => assertRecipientAllowed("dana@example.com", { NODE_ENV: "development" }), "גם פיתוח מקומי מוגבל");
});

test("Production: אין הגבלת נמענים; חסר מפתח = email_not_configured", async () => {
  assert.doesNotThrow(() => assertRecipientAllowed("dana@example.com", PROD));
  await assert.rejects(sendEmail(MSG, { ...PROD, RESEND_API_KEY: "" }), (e: Error) => e.message === "email_not_configured");
});
