import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";

/** findAutoClinic מול מסד מדומה: מוודא את שאילתת הזמינות, הבדיקות המשותפות והתנהגות בהזמנה מקבילה (בלי DB) */

type Row = { startTime: Date; endTime: Date; room: { key: string } };
let rows: Row[] = [];
let lastWhere: { room: { key: { in: string[] } } } | null = null;
let hoursError: Error | null = null;

class FakeBookingError extends Error {}

mock.module("@/lib/prisma", {
  namedExports: {
    prisma: {
      appointment: {
        findMany: async (args: { where: { room: { key: { in: string[] } } } }) => {
          lastWhere = args.where;
          return rows.filter((r) => args.where.room.key.in.includes(r.room.key));
        },
      },
    },
  },
});
mock.module("@/lib/opening-hours-db", {
  namedExports: {
    assertBookable: async () => {
      if (hoursError) throw hoursError;
    },
  },
});
mock.module("@/lib/booking", {
  namedExports: {
    blockingAppointmentWhere: () => ({}),
    validateTimeRange: (s: Date, e: Date) => {
      if (e <= s) throw new FakeBookingError("שעת הסיום חייבת להיות אחרי שעת ההתחלה");
    },
  },
});

const find0 = async (...a: [Parameters<typeof import("@/lib/auto-clinic").findAutoClinic>[0]]) =>
  (await import("@/lib/auto-clinic")).findAutoClinic(...a);

const t = (h: number) => new Date(Date.UTC(2030, 5, 10, h));
const row = (key: string, s: number, e: number): Row => ({ room: { key }, startTime: t(s), endTime: t(e) });
const find = (s = 10, e = 11) => find0({ userId: "u1", startTime: t(s), endTime: t(e) });

beforeEach(() => {
  rows = [];
  lastWhere = null;
  hoursError = null;
});

test("מחפש רק בקליניקות 1–4 והחדר המשולב, לא בסדנאות", async () => {
  await find();
  assert.deepEqual([...lastWhere!.room.key.in].sort(), ["ROOM1", "ROOM1_2", "ROOM2", "ROOM3", "ROOM4"]);
});

test("יום ריק: קליניקה 1", async () => {
  assert.equal(await find(), "ROOM1");
});

test("חסימה עקב הזמנת חדר משולב (1+2): מוצעת קליניקה 3", async () => {
  rows = [row("ROOM1_2", 10, 11)];
  assert.equal(await find(), "ROOM3");
});

test("משמרת/הזמנה רגילה חוסמת: נבחרת הקליניקה הפנויה היחידה", async () => {
  rows = [row("ROOM1", 10, 11), row("ROOM2", 9, 12), row("ROOM4", 10, 11)];
  assert.equal(await find(), "ROOM3");
});

test("אין קליניקה פנויה: null", async () => {
  rows = [row("ROOM1", 10, 11), row("ROOM2", 10, 11), row("ROOM3", 10, 11), row("ROOM4", 10, 11)];
  assert.equal(await find(), null);
});

test("הזמנה מקבילה של לקוח אחר: החיפוש הבא מתעדכן ואינו מחזיר את הקליניקה שנתפסה", async () => {
  rows = [row("ROOM1", 9, 10)];
  assert.equal(await find(), "ROOM1"); // צמודה להזמנה קיימת
  rows.push(row("ROOM1", 10, 11)); // לקוח אחר תפס אותה
  assert.equal(await find(), "ROOM2");
});

test("שעות פעילות/מסלול/שבת נאכפים: השגיאה מועברת ולא נבחרת קליניקה", async () => {
  hoursError = new FakeBookingError("המועד אינו זמין");
  await assert.rejects(find(), /המועד אינו זמין/);
});

test("טווח לא תקין נדחה", async () => {
  await assert.rejects(find(11, 10), /אחרי שעת ההתחלה/);
});
