import { mock, test } from "node:test";
import assert from "node:assert/strict";

/** קישור Google: סיסמה + קוד לכתובת המאומתת שבחשבון. כתובת מהבקשה לא משפיעה */
let user: Record<string, unknown> = {};
const sentTo: string[] = [];

mock.module("@/auth", { namedExports: { auth: async () => ({ user: { id: "u1" } }) } });
mock.module("@/lib/prisma", { namedExports: { prisma: { user: { findUnique: async () => user } } } });
mock.module("@/lib/password", { namedExports: { verifyPassword: async (password: string) => password === "right" } });
mock.module("@/lib/google-auth", {
  namedExports: { GOOGLE_LINK_COOKIE: "caps-google-link", GOOGLE_PROVIDER: "google", LINK_INTENT_MAX_AGE_SECONDS: 60, createLinkIntent: () => "intent" },
});
mock.module("@/lib/email-verification-flow", {
  namedExports: { sendVerificationCode: async (_db: unknown, params: { email: string }) => (sentTo.push(params.email), { outcome: "sent" }) },
});
mock.module("@/lib/email-verification", {
  namedExports: {
    allowVerifyAttempt: async () => true,
    verifyCode: async (_db: unknown, params: { code: string; purpose: string }) =>
      params.code === "123456" && params.purpose === "GOOGLE_LINK" ? { ok: true, userId: "u1" } : { ok: false },
  },
});

const post = async (body: object) => {
  const { POST } = await import("@/app/api/profile/google-link/route");
  return POST(new Request("http://localhost/api/profile/google-link", { method: "POST", body: JSON.stringify(body) }));
};
const cookie = (res: Response) => res.headers.get("set-cookie") ?? "";

test("סיסמה לבדה שולחת קוד לכתובת שבחשבון ואינה מקשרת; רק קוד נכון נותן cookie", async () => {
  user = { id: "u1", role: "CLIENT", email: "owner@example.com", emailVerifiedAt: new Date(), passwordHash: "x", mustChangePassword: false, oauthAccounts: [] };
  const first = await post({ password: "right", email: "attacker@example.com" });
  assert.equal(first.status, 200);
  assert.equal(cookie(first), "");
  assert.deepEqual(sentTo, ["owner@example.com"]);
  assert.equal((await post({ password: "right", code: "000000" })).status, 400);
  assert.equal((await post({ password: "wrong", code: "123456" })).status, 400);
  assert.match(cookie(await post({ password: "right", code: "123456" })), /caps-google-link=intent/);
});

test("בלי כתובת מאומתת אין קישור", async () => {
  user = { ...user, emailVerifiedAt: null };
  sentTo.length = 0;
  const res = await post({ password: "right" });
  assert.equal(res.status, 403);
  assert.equal(cookie(res), "");
  assert.equal(sentTo.length, 0);
});
