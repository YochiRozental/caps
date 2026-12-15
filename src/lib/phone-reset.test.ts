import { test } from "node:test";
import assert from "node:assert/strict";
import { dailyCap, isCoolingOff, coolingOffEnd, PHONE_RESET } from "@/lib/phone-reset";
import { extractVerifyCode, sendVerifyTzintuk, tzintukResetEnabled } from "@/lib/yemot-tzintuk";

const ENV = { PHONE_RESET_TZINTUK_ENABLED: "true", YEMOT_TZINTUK_API_KEY: "k-secret-key", PHONE_RESET_PEPPER: "p".repeat(32) };

test("האיפוס בצינתוק פעיל רק כשהמתג, מפתח ימות ומפתח ה-HMAC מוגדרים", () => {
  assert.equal(tzintukResetEnabled(ENV), true);
  assert.equal(tzintukResetEnabled({ ...ENV, PHONE_RESET_TZINTUK_ENABLED: "false" }), false);
  assert.equal(tzintukResetEnabled({ ...ENV, YEMOT_TZINTUK_API_KEY: "" }), false);
  assert.equal(tzintukResetEnabled({ ...ENV, PHONE_RESET_PEPPER: "short" }), false);
  assert.equal(tzintukResetEnabled({}), false);
});

test("חילוץ verifyCode: ארבע ספרות בלבד, גם מקונן, ומספר מקבל אפסים מובילים", () => {
  assert.equal(extractVerifyCode({ verifyCode: "0482" }), "0482");
  assert.equal(extractVerifyCode({ a: { VerifyCode: "1234" } }), "1234");
  assert.equal(extractVerifyCode({ verifyCode: 12 }), "0012");
  for (const bad of [{}, null, "1234", { verifyCode: "123" }, { verifyCode: "12345" }, { verifyCode: "12a4" }, { verifyCode: 10000 }]) assert.equal(extractVerifyCode(bad), null);
});

test("שליחת צינתוק: המפתח והמספר בגוף POST ולא בכתובת, ותקלות מסווגות בלי חשיפת פרטים", async () => {
  let seen: { url: string; body: string; method: string } | null = null;
  const reply = (status: number, body: unknown) =>
    (async (url: string, init: RequestInit) => ((seen = { url, body: String(init.body), method: String(init.method) }), new Response(JSON.stringify(body), { status }))) as unknown as typeof fetch;

  assert.deepEqual(await sendVerifyTzintuk("0501110011", ENV, reply(200, { responseStatus: "OK", verifyCode: "7391" })), { ok: true, code: "7391" });
  assert.equal(seen!.method, "POST");
  assert.ok(!seen!.url.includes("k-secret-key") && !seen!.url.includes("0501110011") && !seen!.url.includes("?"));
  const body = new URLSearchParams(seen!.body);
  assert.equal(body.get("token"), "k-secret-key");
  assert.equal(body.get("phones"), "0501110011");
  assert.equal(body.get("callerId"), "RAND");

  assert.deepEqual(await sendVerifyTzintuk("0501110011", ENV, reply(200, { responseStatus: "OK" })), { ok: false, reason: "no_code" });
  assert.deepEqual(await sendVerifyTzintuk("0501110011", ENV, reply(200, { responseStatus: "ERROR", verifyCode: "1234" })), { ok: false, reason: "rejected" });
  assert.deepEqual(await sendVerifyTzintuk("0501110011", ENV, reply(500, {})), { ok: false, reason: "rejected" });
  const boom = (async () => { throw new Error("connect ECONNREFUSED k-secret-key"); }) as unknown as typeof fetch;
  assert.deepEqual(await sendVerifyTzintuk("0501110011", ENV, boom), { ok: false, reason: "network" });
});

test("תקרה כללית יומית: ערך לא תקין חוזר לברירת המחדל", () => {
  assert.equal(dailyCap({}), PHONE_RESET.defaultDailyCap);
  assert.equal(dailyCap({ PHONE_RESET_TZINTUK_DAILY_CAP: "40" }), 40);
  for (const bad of ["0", "-3", "abc", "1.5", "100000"]) assert.equal(dailyCap({ PHONE_RESET_TZINTUK_DAILY_CAP: bad }), PHONE_RESET.defaultDailyCap);
});

test("צינון: 24 שעות מהאיפוס, ובלי ערך אין צינון", () => {
  const now = new Date("2026-12-15T10:00:00Z");
  assert.equal(coolingOffEnd(now).toISOString(), "2026-12-16T10:00:00.000Z");
  assert.equal(isCoolingOff({ coolingOffUntil: coolingOffEnd(now) }, now), true);
  assert.equal(isCoolingOff({ coolingOffUntil: coolingOffEnd(now) }, new Date("2026-12-16T10:00:00Z")), false);
  assert.equal(isCoolingOff({ coolingOffUntil: null }, now), false);
  assert.equal(isCoolingOff({}, now), false);
});
