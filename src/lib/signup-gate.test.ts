import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest, type NextFetchEvent } from "next/server";
import { encode } from "next-auth/jwt";
import { LEGAL_DOCUMENTS } from "@/content/legal";
import { isOpenDuringSignup } from "@/lib/signup-gate";

/** שער השלמת הרשמה, דרך ה-proxy האמיתי עם עוגיית Session אמיתית ומסד מדומה */
process.env.AUTH_SECRET = "test-secret-for-signup-gate";
process.env.AUTH_URL = "http://localhost:3000";

type Row = Record<string, unknown>;
let row: Row;
mock.module("@/lib/prisma", { namedExports: { prisma: { user: { findUnique: async () => ({ ...row }) } } } });

const incomplete = (): Row => ({
  role: "CLIENT", status: "PENDING", email: "g@gmail.com", emailVerifiedAt: new Date(), signupPending: false, passwordHash: null,
  createdAt: new Date("2026-12-10T00:00:00Z"), firstName: "ג", lastName: "ל", phone: null, idNumber: null, adultDeclaredAt: null,
  _count: { oauthAccounts: 1 },
});
const completed = (): Row => ({ ...incomplete(), phone: "0501234567", idNumber: "000300111", adultDeclaredAt: new Date() });

beforeEach(() => {
  row = incomplete();
});

/** מה שקורה לבקשה: נתיב ההפניה, קוד השגיאה, או "pass" */
async function visit(path: string, opts: { method?: string; token?: Row | null } = {}) {
  const { default: proxy } = await import("@/proxy");
  const headers: Record<string, string> = {};
  if (opts.token !== null) {
    const token = { id: "g1", role: "CLIENT", status: "PENDING", ev: true, ...opts.token };
    headers.cookie = `authjs.session-token=${await encode({ token, secret: process.env.AUTH_SECRET!, salt: "authjs.session-token" })}`;
  }
  const res = (await proxy(new NextRequest(`http://localhost:3000${path}`, { method: opts.method ?? "GET", headers }), {} as NextFetchEvent)) as Response;
  const location = res.headers.get("location");
  if (location) {
    const url = new URL(location);
    return url.pathname + url.search;
  }
  return res.status === 200 ? "pass" : String(res.status);
}

test("הרשמה שלא הושלמה: כל דף (כולל URL ישיר) מופנה להשלמת הפרטים", async () => {
  for (const path of ["/", "/pricing", "/gallery", "/login", "/register"]) assert.equal(await visit(path), "/complete-profile", path);
  for (const path of ["/booking", "/booking/my", "/profile", "/profile/hours", "/account-status"]) {
    assert.equal(await visit(path), `/complete-profile?next=${encodeURIComponent(path)}`, path);
  }
});

test("הרשמה שלא הושלמה: מסך ההשלמה, המסמכים, ההתנתקות ושמירת הפרטים פתוחים, ושאר ה-API חסום", async () => {
  for (const path of ["/complete-profile", "/complete-profile?next=%2Fbooking", "/brand/logo.png", ...Object.values(LEGAL_DOCUMENTS).map((d) => d.path)]) {
    assert.equal(await visit(path), "pass", path);
  }
  assert.equal(await visit("/api/auth/signout", { method: "POST" }), "pass");
  assert.equal(await visit("/api/auth/session"), "pass");
  assert.equal(await visit("/api/profile", { method: "PUT" }), "pass");
  for (const path of ["/api/appointments", "/api/profile/ivr-pin", "/api/profile/set-password", "/api/shifts", "/api/payments/x"]) {
    assert.equal(await visit(path, { method: "POST" }), "403", path);
  }
});

test("אחרי שמירת כל הפרטים אותו Session ישן נכנס כרגיל, בלי הפניה חזרה", async () => {
  row = completed();
  for (const path of ["/", "/booking", "/booking/my", "/profile", "/account-status", "/complete-profile"]) assert.equal(await visit(path), "pass", path);
});

test("מייל שטרם אומת: קודם אימות (גם אחרי שמירת הפרטים), בלי לולאה; אחרי אימות ה-Session הישן אינו מחזיר לאימות", async () => {
  row = { ...incomplete(), emailVerifiedAt: null };
  assert.equal(await visit("/booking", { token: { ev: false } }), "/verify-email");
  assert.equal(await visit("/complete-profile", { token: { ev: false } }), "/verify-email");
  assert.equal(await visit("/verify-email", { token: { ev: false } }), "pass");
  row = { ...completed(), emailVerifiedAt: null };
  assert.equal(await visit("/", { token: { ev: false } }), "/verify-email");
  row = incomplete();
  assert.equal(await visit("/complete-profile", { token: { ev: false } }), "pass");
  row = completed();
  assert.equal(await visit("/booking", { token: { ev: false } }), "pass");
});

test("מי שאינו הרשמה חלקית לא מושפע: אורח, מנהל, מאושר, חסום וחשבון עם סיסמה", async () => {
  assert.equal(await visit("/booking", { token: null }), "pass");
  assert.equal(await visit("/admin", { token: { role: "ADMIN", status: "APPROVED" } }), "pass");
  for (const over of [{ status: "APPROVED" }, { status: "BLOCKED" }, { passwordHash: "h" }, { _count: { oauthAccounts: 0 } }]) {
    row = { ...incomplete(), ...over };
    assert.equal(await visit("/profile"), "pass", JSON.stringify(over));
  }
});

test("רשימת הנתיבים הפתוחים אינה רחבה מדי", () => {
  for (const path of ["/profile", "/booking.png/x", "/termsx"]) assert.equal(isOpenDuringSignup(path, "GET"), false, path);
  assert.equal(isOpenDuringSignup("/api/profile", "GET"), false);
  assert.equal(isOpenDuringSignup("/api/payments/a.png", "GET"), false);
});
