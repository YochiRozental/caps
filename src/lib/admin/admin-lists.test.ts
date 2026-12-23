import { after, before, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";

/**
 * רשימות הניהול (הזמנות, כרטיסיות) מול מסד אמיתי: כל הרשומות של כלל הלקוחות, הגבלה ללקוח אחד, מצבים ומסננים,
 * פרטי תשלום, והרשאת מנהל. רצות רק כש-ADMINLISTS_TEST_DATABASE_URL מוגדר (npm run test:db -- adminlists).
 */
const testUrl = process.env.ADMINLISTS_TEST_DATABASE_URL;

describe("רשימות הניהול מול מסד נתונים", { skip: !testUrl && "ADMINLISTS_TEST_DATABASE_URL לא מוגדר" }, () => {
  let prisma: PrismaClient;
  let session: { user: { id: string; role: string } } | null = null;
  const ids = { admin: "", a: "", b: "", debtAppt: "" };
  const day = 86_400_000;

  mock.module("@/auth", { namedExports: { auth: async () => session } });

  const get = async (route: "appointments" | "packages", query: Record<string, string> = {}, filters?: unknown[]) => {
    const params = new URLSearchParams({ page: "1", pageSize: "50", ...query });
    if (filters) params.set("filters", JSON.stringify(filters));
    const mod = route === "appointments" ? await import("@/app/api/admin/appointments/route") : await import("@/app/api/admin/packages/route");
    const res = await mod.GET(new Request(`http://local.test/api/admin/${route}?${params}`));
    return { status: res.status, body: await res.json() };
  };

  before(async () => {
    const parsed = new URL(testUrl!);
    if (!["localhost", "127.0.0.1"].includes(parsed.hostname) || !parsed.pathname.endsWith("_test")) throw new Error("מסד בדיקות מקומי בלבד");
    process.env.DATABASE_URL = testUrl;
    const { PrismaClient } = await import("@/generated/prisma/client");
    const { PrismaPg } = await import("@prisma/adapter-pg");
    prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: testUrl }) });
    const user = async (name: string, role: "ADMIN" | "CLIENT") => (await prisma.user.create({ data: { name, email: `${name}@example.test`, role, status: "APPROVED", emailVerifiedAt: new Date() } })).id;
    ids.admin = await user("admin", "ADMIN");
    ids.a = await user("alpha", "CLIENT");
    ids.b = await user("beta", "CLIENT");
    const room = await prisma.room.create({ data: { key: "ROOM1", name: "חדר 1" } });
    const appt = async (userId: string, offsetDays: number, status: "CONFIRMED" | "CANCELLED") => {
      const start = new Date(Date.now() + offsetDays * day);
      return (await prisma.appointment.create({ data: { userId, roomId: room.id, startTime: start, endTime: new Date(start.getTime() + 3_600_000), status } })).id;
    };
    await appt(ids.a, -30, "CONFIRMED");
    ids.debtAppt = await appt(ids.a, 3, "CONFIRMED");
    await appt(ids.a, 4, "CANCELLED");
    await appt(ids.b, 5, "CONFIRMED");
    await prisma.debt.create({ data: { userId: ids.a, appointmentId: ids.debtAppt, amountAgorot: 5000, createdById: ids.admin } });
    const pkg = (userId: string, data: { minutesRemaining?: number; expiresAt?: Date; cancelledAt?: Date }) =>
      prisma.hoursPackage.create({ data: { userId, hours: 5, pricePaidAgorot: 30000, minutesTotal: 300, minutesRemaining: 300, expiresAt: new Date(Date.now() + 90 * day), ...data } });
    await pkg(ids.a, {});
    await pkg(ids.a, { minutesRemaining: 0 });
    await pkg(ids.a, { expiresAt: new Date(Date.now() - day) });
    await pkg(ids.a, { cancelledAt: new Date(), minutesRemaining: 0 });
    await pkg(ids.b, {});
    session = { user: { id: ids.admin, role: "ADMIN" } };
  });

  after(async () => {
    await prisma?.$disconnect();
    const { prisma: app } = await import("@/lib/prisma");
    await app.$disconnect();
  });

  test("ללא מסננים: כל ההזמנות של כל הלקוחות, כולל היסטוריות ומבוטלות", async () => {
    assert.equal((await get("appointments")).body.total, 4);
  });

  test("userId מגביל ללקוח, ומשתלב עם מסנני מועד וסטטוס", async () => {
    assert.equal((await get("appointments", { userId: ids.a })).body.total, 3);
    assert.equal((await get("appointments", { userId: ids.a }, [{ key: "when", op: "in", values: ["PAST"] }])).body.total, 1);
    assert.equal((await get("appointments", { userId: ids.b }, [{ key: "status", op: "in", values: ["CANCELLED"] }])).body.total, 0);
  });

  test("שורת הזמנה כוללת את החוב שלה", async () => {
    const rows = (await get("appointments", { userId: ids.a })).body.appointments as { id: string; debts: { remainingAgorot: number }[] }[];
    assert.equal(rows.find((r) => r.id === ids.debtAppt)?.debts[0]?.remainingAgorot, 5000);
  });

  test("כרטיסיות: כל המצבים, סינון לפי מצב והגבלה ללקוח", async () => {
    assert.equal((await get("packages")).body.total, 5);
    assert.equal((await get("packages", { userId: ids.a })).body.total, 4);
    for (const state of ["ACTIVE", "USED", "EXPIRED", "CANCELLED"]) {
      assert.equal((await get("packages", { userId: ids.a }, [{ key: "state", op: "in", values: [state] }])).body.total, 1, state);
    }
  });

  test("לא מנהל אינו רואה רשימות", async () => {
    session = { user: { id: ids.a, role: "CLIENT" } };
    assert.equal((await get("appointments", { userId: ids.a })).status, 403);
    assert.equal((await get("packages", { userId: ids.a })).status, 403);
    session = null;
    assert.equal((await get("packages")).status, 401);
  });

  test("בחירת לקוח: כל הזכאים בלי הקלדה, ממוינים לפי שם; חיפוש בכל חלק של שם, טלפון, ת\"ז ואימייל; הרשאת מנהל", async () => {
    const mk = (name: string, extra: Record<string, unknown>) => prisma.user.create({ data: { name, role: "CLIENT", status: "APPROVED", emailVerifiedAt: new Date(), ...extra } as never });
    await mk("תמר זילבר", { firstName: "תמר", lastName: "זילבר", phone: "0527654321", idNumber: "034567891", email: "tz.office@example.test" });
    await mk("אביגיל כץ", { firstName: "אביגיל", lastName: "כץ", phone: "0541112222" });
    await mk("בתיה ממתינה", { status: "PENDING", email: "waiting@example.test" });

    session = { user: { id: ids.admin, role: "ADMIN" } };
    const { POST } = await import("@/app/api/admin/customers/route");
    const search = async (q: string, scope = "ORDER") => {
      const res = await POST(new Request("http://local.test/api/admin/customers", { method: "POST", body: JSON.stringify({ q, scope }) }));
      return { status: res.status, rows: ((await res.json()).customers ?? []) as Record<string, string>[] };
    };
    const names = async (q: string, scope?: string) => (await search(q, scope)).rows.map((r) => r.name);

    const all = await names("");
    assert.deepEqual(all, [...all].sort((a, b) => a.localeCompare(b, "he")));
    assert.ok(all.includes("תמר זילבר") && all.includes("אביגיל כץ") && all.includes("alpha"));
    assert.ok(!all.includes("admin") && !all.includes("בתיה ממתינה"), "רק לקוחות מאושרים");
    assert.ok((await names("", "TRANSFER")).includes("בתיה ממתינה"));
    for (const q of ["ילב", "מר ז", "ז", "7654", "052-765", "4567", "office@", "LPH"]) {
      const found = await names(q);
      assert.ok(found.includes(q === "LPH" ? "alpha" : "תמר זילבר"), q);
      assert.ok(!found.includes("אביגיל כץ"), q);
    }
    assert.deepEqual(await names("אין כזה"), []);
    assert.ok((await search("")).rows.every((r) => !("idNumber" in r)));

    const admin = session!;
    session = { user: { id: ids.a, role: "CLIENT" } };
    assert.equal((await search("")).status, 403);
    session = null;
    assert.equal((await search("")).status, 403);
    session = admin;
  });
});
