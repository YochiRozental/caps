import { mock, test } from "node:test";
import assert from "node:assert/strict";
import type { Line, Session } from "@/ivr/session";

// מחירון המשמרות בקו (שלוחות 4 ו-8): מחיר לשעה, זהה לזה שבעמוד המחירון באתר. ללא מסד נתונים.

const windows = [
  { id: "A", name: "בוקר", startMinutes: 7 * 60, endMinutes: 11 * 60, monthlyPriceAgorot: 48000, workshopMonthlyPriceAgorot: 96000, active: true, sortOrder: 0 },
  { id: "B", name: "ערב", startMinutes: 19 * 60 + 15, endMinutes: 23 * 60, monthlyPriceAgorot: 52501, workshopMonthlyPriceAgorot: 90000, active: true, sortOrder: 1 },
];
mock.module("@/lib/shifts/windows-db", { namedExports: { listShiftWindows: async () => windows } });
mock.module("@/lib/prisma", { namedExports: { prisma: { shift: { findFirst: async () => null } } } });
mock.module("@/ivr/session", { namedExports: { currentUser: async () => ({ status: "APPROVED", emailVerified: new Date(), mustChangePassword: false }) } });
mock.module("@/lib/payments/pricing-db", {
  namedExports: { getRegularPricing: async () => ({}), hourlyAgorotFor: () => 0 },
});
mock.module("@/lib/payments/catalog-db", { namedExports: { listCatalog: async () => [] } });

test("שלוחה 8 בחירה 3: מחיר לשעה לקפסולה ולסדנאות, כולל אגורות", async () => {
  process.env.SHIFTS_ENABLED = "true";
  const { pricing } = await import("@/ivr/flows/pricing");
  const heard: string[] = [];
  const done = new Error("done");
  const answers = ["3"];
  const d = {
    menu: async (text: string) => {
      heard.push(text);
      const key = answers.shift();
      if (!key) throw done;
      return key;
    },
  };
  await assert.rejects(pricing({ d } as unknown as Line), done);
  assert.equal(
    heard[1],
    "בוקר, משעה 7 עד 11, בקפסולה 30 שקלים לשעה, בסדנאות 60 שקלים לשעה, " +
      "ערב, משעה 19 ו15 דקות עד 23, בקפסולה 35 שקלים לשעה, בסדנאות 60 שקלים לשעה, " +
      "בקפסולה 1 ו2 כפול, 12 מפגשים בעסקה אחת, לשמיעה חוזרת 1, לחזרה כוכבית",
  );
});

test("שלוחה 4, למשמרות ומחירים: אותו מחירון כמו בשלוחה 8", async () => {
  process.env.SHIFTS_ENABLED = "true";
  const { sessions } = await import("@/ivr/flows/sessions");
  const { sessionPriceList } = await import("@/ivr/flows/pricing");
  const heard: string[] = [];
  const done = new Error("done");
  const answers = ["2"];
  const d = {
    menu: async (text: string) => {
      heard.push(text);
      const key = answers.shift();
      if (!key) throw done;
      return key;
    },
  };
  await assert.rejects(sessions({ d, userId: "u", payments: { provider: {} } } as unknown as Session), done);
  assert.equal(heard[1], `${sessionPriceList(windows)}, לשמיעה חוזרת 1`);
  assert.doesNotMatch(heard[1], /לחודש|המסלול המלא/);
});
