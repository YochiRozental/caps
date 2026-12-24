import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/** POST /api/appointments/auto-clinic: הרשאות, אימות קלט ותגובות. הנתיב בוחר בלבד ואינו יוצר הזמנה (בדיקה בלי DB) */

let authResponse: Response | null = null;
let result: string | null = "ROOM2";
let thrown: Error | null = null;
let created = 0;
class FakeBookingError extends Error {}

mock.module("@/lib/payments/flow", {
  namedExports: {
    requireBookingUser: async () => (authResponse ? { response: authResponse } : { user: { id: "u1", role: "CLIENT" } }),
  },
});
mock.module("@/lib/booking-error", { namedExports: { BookingError: FakeBookingError } });
mock.module("@/lib/auto-clinic", {
  namedExports: {
    findAutoClinic: async () => {
      if (thrown) throw thrown;
      return result;
    },
  },
});
mock.module("@/lib/booking", {
  namedExports: {
    createAppointment: async () => {
      created++;
    },
    createBookingHold: async () => {
      created++;
    },
  },
});

const POST = async (r: Request) => (await import("@/app/api/appointments/auto-clinic/route")).POST(r);

const req = (body: unknown) =>
  new Request("http://x/api/appointments/auto-clinic", { method: "POST", body: JSON.stringify(body) });
const hour = (h: number) => new Date(Date.UTC(2030, 5, 10, h)).toISOString();
const ok = { startTime: hour(10), endTime: hour(11) };

beforeEach(() => {
  authResponse = null;
  result = "ROOM2";
  thrown = null;
  created = 0;
});

test("לא מחובר: מחזיר את תגובת ההרשאה (401)", async () => {
  authResponse = new Response(JSON.stringify({ code: "AUTH_REQUIRED" }), { status: 401 });
  assert.equal((await POST(req(ok))).status, 401);
});

test("בחירה מוצלחת: מחזיר roomKey ואינו יוצר הזמנה/החזקה", async () => {
  const res = await POST(req(ok));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { roomKey: "ROOM2" });
  assert.equal(created, 0);
});

test("אין קליניקה פנויה: 404 והודעה בעברית", async () => {
  result = null;
  const res = await POST(req(ok));
  assert.equal(res.status, 404);
  const data = await res.json();
  assert.equal(data.code, "NO_CLINIC_AVAILABLE");
  assert.match(data.error, /אין קליניקה פנויה/);
});

test("קלט חסר או לא תקין: 400", async () => {
  assert.equal((await POST(req({}))).status, 400);
  assert.equal((await POST(req({ startTime: "x", endTime: "y" }))).status, 400);
});

test("טווח שאינו 1–4 שעות שלמות: 400", async () => {
  for (const endTime of [new Date(Date.parse(hour(10)) + 90 * 60_000).toISOString(), hour(15)]) {
    const res = await POST(req({ startTime: hour(10), endTime }));
    assert.equal(res.status, 400, endTime);
  }
});

test("שגיאת הזמנה (שעות פעילות/שבת): 409 עם ההודעה", async () => {
  thrown = new FakeBookingError("המועד אינו זמין");
  const res = await POST(req(ok));
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "המועד אינו זמין");
});
