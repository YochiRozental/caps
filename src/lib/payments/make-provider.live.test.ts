import { test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";
import { getPaymentProvider, getRealProviderConfigProblem } from "@/lib/payments/config";
import { MakeGrowPaymentProvider, isSandboxHost } from "@/lib/payments/make-provider";
import { PaymentConfigError, PaymentError } from "@/lib/payments/provider";

/**
 * סליקה אמיתית (live) דרך Make: נפתחת רק בתנאים מפורשים ומצטברים, וכל סטייה חוסמת את הספק כולו (כשל סגור).
 * מצב Staging (sandbox) נשאר בדיוק כמו קודם.
 */

const CREATE = "https://hook.eu1.make.com/live-create-secret";
const VERIFY = "https://hook.eu1.make.com/live-verify-secret";
const API_KEY = "L".repeat(32);
const VERIFY_KEY = "V".repeat(32);

const live: Record<string, string> = {
  PAYMENT_PROVIDER: "make",
  PAYMENT_ENVIRONMENT: "live",
  MAKE_LIVE_ENABLED: "true",
  MAKE_PAYMENT_WEBHOOK_URL: CREATE,
  MAKE_PAYMENT_API_KEY: API_KEY,
  MAKE_VERIFY_WEBHOOK_URL: VERIFY,
  MAKE_VERIFY_API_KEY: VERIFY_KEY,
  MAKE_PAYMENT_RETURN_BASE_URL: "https://caps.co.il",
  MAKE_PAYMENT_CHECKOUT_HOSTS: "pay.grow.link",
  RENDER_EXTERNAL_HOSTNAME: "caps.onrender.com",
};

const staging: Record<string, string> = {
  PAYMENT_PROVIDER: "make",
  PAYMENT_ENVIRONMENT: "sandbox",
  MAKE_VERIFICATION_CONFIRMED: "true",
  MAKE_PAYMENT_WEBHOOK_URL: CREATE,
  MAKE_PAYMENT_API_KEY: API_KEY,
  MAKE_VERIFY_WEBHOOK_URL: VERIFY,
  MAKE_VERIFY_API_KEY: VERIFY_KEY,
  MAKE_PAYMENT_RETURN_BASE_URL: "https://caps-staging-ppb1.onrender.com",
  MAKE_PAYMENT_CHECKOUT_HOSTS: "sandbox.grow.link,sandbox.meshulam.co.il",
  STAGING_GATE_ENABLED: "true",
  STAGING_GATE_PASSWORD: "p".repeat(16),
  RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com",
};

const without = (env: Record<string, string>, key: string) => {
  const copy = { ...env };
  delete copy[key];
  return copy;
};

const blocked = (env: Record<string, string>, re: RegExp) =>
  assert.throws(
    () => getPaymentProvider(env),
    (e: Error) => e instanceof PaymentConfigError && re.test(e.message) && !e.message.includes(API_KEY) && !e.message.includes("secret"),
    re.source
  );

test("live: תצורה מלאה ומפורשת בשירות Production מחזירה ספק live", () => {
  const p = getPaymentProvider(live);
  assert.equal(p.name, "make-grow");
  assert.equal(p.environment, "live");
  assert.equal(getRealProviderConfigProblem(live), null);
  // approveTransaction אופציונלי גם ב-live
  assert.equal(getPaymentProvider({ ...live, MAKE_APPROVE_WEBHOOK_URL: "https://hook.eu1.make.com/approve", MAKE_APPROVE_API_KEY: "A".repeat(32) }).environment, "live");
});

test("live: בלי MAKE_LIVE_ENABLED=true מפורש - חסום", () => {
  blocked(without(live, "MAKE_LIVE_ENABLED"), /MAKE_LIVE_ENABLED/);
  for (const v of ["", "false", "TRUE", "1", "yes"]) blocked({ ...live, MAKE_LIVE_ENABLED: v }, /MAKE_LIVE_ENABLED/);
  // וגם כשל סגור בזרימה: ספק אמיתי שהוגדר אבל חסום מדווח כבעיה (לא מדלגים בשקט על תשלום)
  assert.match(getRealProviderConfigProblem(without(live, "MAKE_LIVE_ENABLED")) ?? "", /MAKE_LIVE_ENABLED/);
});

test("live: חסום בשירות Staging, מקומית, או כשמשתני Staging קיימים", () => {
  blocked({ ...live, RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com" }, /Production/);
  blocked(without(live, "RENDER_EXTERNAL_HOSTNAME"), /Production/);
  blocked({ ...live, RENDER_EXTERNAL_HOSTNAME: "caps.onrender.com", STAGING_GATE_EXTRA_HOSTS: "caps.onrender.com" }, /Production/);
  blocked({ ...live, STAGING_GATE_ENABLED: "true" }, /Staging/);
  blocked({ ...live, STAGING_GATE_ENABLED: "true", STAGING_GATE_PASSWORD: "p".repeat(16) }, /Staging/);
  blocked({ ...live, MAKE_VERIFICATION_CONFIRMED: "true" }, /MAKE_VERIFICATION_CONFIRMED/);
});

test("live: מארחי sandbox, Payment Process, HTTP ומפתחות קצרים - חסומים", () => {
  blocked({ ...live, MAKE_PAYMENT_CHECKOUT_HOSTS: "sandbox.grow.link" }, /sandbox/);
  blocked({ ...live, MAKE_PAYMENT_CHECKOUT_HOSTS: "pay.grow.link,sandbox.meshulam.co.il" }, /sandbox/);
  blocked({ ...live, MAKE_PAYMENT_FLOW: "process" }, /Payment Process/);
  blocked({ ...live, MAKE_PROCESS_WEBHOOK_URL: "https://hook.eu1.make.com/p" }, /Payment Process/);
  blocked({ ...live, MAKE_PAYMENT_WEBHOOK_URL: "http://hook.eu1.make.com/x" }, /MAKE_PAYMENT_WEBHOOK_URL/);
  blocked({ ...live, MAKE_VERIFY_API_KEY: "short" }, /MAKE_VERIFY_API_KEY/);
  blocked({ ...live, MAKE_PAYMENT_RETURN_BASE_URL: "http://caps.co.il" }, /MAKE_PAYMENT_RETURN_BASE_URL/);
  blocked(without(live, "MAKE_PAYMENT_CHECKOUT_HOSTS"), /MAKE_PAYMENT_CHECKOUT_HOSTS/);
});

test("סביבת תשלום: רק sandbox או live; ערך אחר או חסר - חסום", () => {
  for (const v of ["production", "LIVE", "prod", ""]) blocked({ ...live, PAYMENT_ENVIRONMENT: v }, /PAYMENT_ENVIRONMENT/);
  blocked(without(live, "PAYMENT_ENVIRONMENT"), /PAYMENT_ENVIRONMENT/);
});

test("Staging ללא שינוי: sandbox עם שער פעיל עובד; בלי שער או בשירות Production - חסום; MAKE_LIVE_ENABLED אינו עוקף", () => {
  const p = getPaymentProvider(staging);
  assert.equal(p.environment, "sandbox");
  blocked(without(staging, "MAKE_VERIFICATION_CONFIRMED"), /MAKE_VERIFICATION_CONFIRMED/);
  blocked({ ...staging, STAGING_GATE_ENABLED: "false" }, /Staging/);
  blocked({ ...staging, RENDER_EXTERNAL_HOSTNAME: "caps.onrender.com" }, /Staging/);
  // דגל live לבדו אינו פותח sandbox מחוץ ל-Staging
  blocked({ ...staging, MAKE_LIVE_ENABLED: "true", RENDER_EXTERNAL_HOSTNAME: "caps.onrender.com" }, /Staging/);
});

test("בנאי הספק: live עם מארח sandbox או Payment Process נדחה; סביבה לא מוכרת נדחית", () => {
  const db = {} as unknown as PrismaClient;
  const base = { webhookUrl: CREATE, apiKey: API_KEY, environment: "live" as const, allowedCheckoutHosts: ["pay.grow.link"], db };
  assert.equal(new MakeGrowPaymentProvider(base).environment, "live");
  assert.throws(() => new MakeGrowPaymentProvider({ ...base, allowedCheckoutHosts: ["sandbox.grow.link"] }), PaymentError);
  assert.throws(() => new MakeGrowPaymentProvider({ ...base, flow: "process" }), PaymentError);
  assert.throws(
    () => new MakeGrowPaymentProvider({ ...base, process: { create: { webhookUrl: CREATE, apiKey: API_KEY }, verify: { webhookUrl: VERIFY, apiKey: VERIFY_KEY } } }),
    PaymentError
  );
  assert.throws(() => new MakeGrowPaymentProvider({ ...base, environment: "prod" as unknown as "live" }), PaymentError);
});

test("isSandboxHost", () => {
  for (const h of ["sandbox.grow.link", "sandbox.meshulam.co.il", "a.sandbox.example", "sandbox-2.grow.link"]) assert.equal(isSandboxHost(h), true, h);
  for (const h of ["pay.grow.link", "grow.link", "meshulam.co.il", "notsandbox.grow.link"]) assert.equal(isSandboxHost(h), false, h);
});
