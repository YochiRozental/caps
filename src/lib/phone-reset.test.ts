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

  const fail = async (status: number, payload: unknown) => {
    const result = await sendVerifyTzintuk("0501110011", ENV, reply(status, payload));
    assert.ok(!result.ok);
    return result;
  };
  assert.equal((await fail(200, { responseStatus: "OK" })).reason, "no_code");
  assert.equal((await fail(200, { responseStatus: "ERROR", verifyCode: "1234" })).reason, "rejected");
  assert.equal((await fail(500, {})).reason, "rejected");
  // רק דחייה מפורשת של ימות נחשבת "לא יצא צינתוק"
  assert.equal((await fail(200, { responseStatus: "Exception", message: "Low unit balance" })).notSent, true);
  assert.equal((await fail(500, {})).notSent, undefined);
  assert.equal((await fail(200, { responseStatus: "OK" })).notSent, undefined);

  // פרטי הדחייה ללוג: קוד השגיאה של ימות נשאר; המפתח, המספר, קוד האימות ומחרוזות דמויות מפתח לא
  const { detail } = await fail(200, {
    responseStatus: "ERROR",
    messageCode: 120,
    message: "callerId not allowed for k-secret-key to 050-111-0011 (0501110011) code 7391 session AbCdEf0123456789xyz",
    verifyCode: "7391",
  });
  assert.match(detail!, /^http=200 status=ERROR code=120 message="callerId not allowed for \*\*\* to # /);
  for (const secret of ["k-secret-key", "0501110011", "050-111", "7391", "AbCdEf0123456789xyz"]) assert.ok(!detail!.includes(secret), detail);
  assert.match(detail!, /fields=responseStatus,messageCode,message,verifyCode$/);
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
