import { test } from "node:test";
import assert from "node:assert/strict";
import {
  allocatePackageMinutes,
  formatAgorot,
  packageExpiry,
  packageSavingsAgorot,
  isWorkshopRoom,
  regularPriceAgorot,
  splitBookingPrice,
  trialDiscountAgorot,
  TRIAL_DISCOUNT_PERCENT,
  type HoursPackageOption,
} from "@/lib/payments/pricing";
import { creditExpiry, isAutoRefundEligible } from "@/lib/payments/policy";

const HOURLY_AGOROT = 7500; // 75 ₪ לשעה, ערך הבדיקה הנוכחי (ראו RegularPricing)
const HOURS_PACKAGES: HoursPackageOption[] = [
  { hours: 5, priceAgorot: 30000 },
  { hours: 10, priceAgorot: 55000 },
  { hours: 20, priceAgorot: 100000 },
];

test("regular price: 75 per hour, 18.75 per quarter hour", () => {
  assert.equal(regularPriceAgorot(15, HOURLY_AGOROT), 1875);
  assert.equal(regularPriceAgorot(60, HOURLY_AGOROT), 7500);
  assert.equal(regularPriceAgorot(90, HOURLY_AGOROT), 11250);
  assert.throws(() => regularPriceAgorot(20, HOURLY_AGOROT), RangeError);
  assert.throws(() => regularPriceAgorot(0, HOURLY_AGOROT), RangeError);
});

test("package prices match the price list and are cheaper than regular", () => {
  assert.deepEqual(
    HOURS_PACKAGES.map((p) => [p.hours, p.priceAgorot]),
    [[5, 30000], [10, 55000], [20, 100000]]
  );
  for (const p of HOURS_PACKAGES) assert.ok(packageSavingsAgorot(p, HOURLY_AGOROT) > 0);
  assert.equal(packageSavingsAgorot(HOURS_PACKAGES[0], HOURLY_AGOROT), 5 * 7500 - 30000);
});

test("package expires one year after purchase, leap day clamped", () => {
  assert.equal(packageExpiry(new Date("2026-03-10T08:00:00Z")).toISOString(), "2027-03-10T08:00:00.000Z");
  assert.equal(packageExpiry(new Date("2028-02-29T08:00:00Z")).toISOString(), "2029-02-28T08:00:00.000Z");
});

const now = new Date("2026-06-01T00:00:00Z");

test("allocation uses the package that expires first", () => {
  const result = allocatePackageMinutes(
    [
      { id: "late", expiresAt: new Date("2027-01-01Z"), minutesRemaining: 120 },
      { id: "soon", expiresAt: new Date("2026-07-01Z"), minutesRemaining: 45 },
    ],
    90,
    now
  );
  assert.deepEqual(result.allocations, [
    { packageId: "soon", minutes: 45 },
    { packageId: "late", minutes: 45 },
  ]);
  assert.equal(result.shortfallMinutes, 0);
});

test("allocation ignores expired and empty packages and reports shortfall", () => {
  const result = allocatePackageMinutes(
    [
      { id: "expired", expiresAt: new Date("2026-05-31Z"), minutesRemaining: 600 },
      { id: "expires-now", expiresAt: now, minutesRemaining: 600 },
      { id: "empty", expiresAt: new Date("2026-08-01Z"), minutesRemaining: 0 },
      { id: "ok", expiresAt: new Date("2026-09-01Z"), minutesRemaining: 30 },
    ],
    60,
    now
  );
  assert.deepEqual(result.allocations, [{ packageId: "ok", minutes: 30 }]);
  assert.equal(result.shortfallMinutes, 30);
});

test("allocation does not mutate its input", () => {
  const pkgs = [{ id: "a", expiresAt: new Date("2027-01-01Z"), minutesRemaining: 60 }];
  allocatePackageMinutes(pkgs, 30, now);
  assert.equal(pkgs[0].minutesRemaining, 60);
});

test("booking split combines package balance with regular payment", () => {
  const pkgs = [{ id: "a", expiresAt: new Date("2027-01-01Z"), minutesRemaining: 45 }];
  const split = splitBookingPrice(60, pkgs, now, HOURLY_AGOROT);
  assert.equal(split.packageMinutes, 45);
  assert.equal(split.regularMinutes, 15);
  assert.equal(split.regularPriceAgorot, 1875);

  const full = splitBookingPrice(30, pkgs, now, HOURLY_AGOROT);
  assert.equal(full.regularPriceAgorot, 0);

  const none = splitBookingPrice(60, [], now, HOURLY_AGOROT);
  assert.equal(none.regularPriceAgorot, 7500);
});

test("cancellation: no automatic refund within 24h of start, unless admin exception", () => {
  const start = new Date("2026-06-10T10:00:00Z");
  assert.equal(isAutoRefundEligible({ startTime: start, now: new Date("2026-06-08T10:00:00Z") }), true);
  assert.equal(isAutoRefundEligible({ startTime: start, now: new Date("2026-06-09T10:00:00Z") }), true);
  assert.equal(isAutoRefundEligible({ startTime: start, now: new Date("2026-06-09T10:00:01Z") }), false);
  assert.equal(isAutoRefundEligible({ startTime: start, now: new Date("2026-06-10T09:00:00Z") }), false);
  assert.equal(isAutoRefundEligible({ startTime: start, now: new Date("2026-06-10T09:00:00Z"), adminException: true }), true);
});

test("credit is valid for 30 days", () => {
  assert.equal(creditExpiry(new Date("2026-06-01T00:00:00Z")).toISOString(), "2026-07-01T00:00:00.000Z");
});

test("trial discount: 25% of 75 ₪ is 56.25 ₪ off (18.75 ₪ discount)", () => {
  assert.equal(TRIAL_DISCOUNT_PERCENT, 25);
  assert.equal(trialDiscountAgorot(HOURLY_AGOROT), 1875); // 18.75 ₪ מתוך 75 ₪
  assert.equal(HOURLY_AGOROT - trialDiscountAgorot(HOURLY_AGOROT), 5625); // 56.25 ₪
});

test("trial discount rounds to the nearest agora", () => {
  assert.equal(trialDiscountAgorot(11250), 2813); // 90 דק' (112.50 ₪): 25% = 28.125, מתעגל ל-28.13
  assert.equal(trialDiscountAgorot(0), 0);
});

test("formatAgorot", () => {
  assert.equal(formatAgorot(4160), "41.60");
  assert.equal(formatAgorot(5), "0.05");
  assert.equal(formatAgorot(275600), "2756.00");
});

test("workshop room is the only room priced separately", () => {
  assert.equal(isWorkshopRoom("WORKSHOP"), true);
  for (const k of ["ROOM1", "ROOM2", "ROOM3", "ROOM4", "ROOM1_2"]) assert.equal(isWorkshopRoom(k), false, k);
});

test("קפסולה 1+2: מחיר שעה כפול ממחיר חדר רגיל, מאותו מקור מחירים; חדר סדנאות ושאר החדרים ללא שינוי", async () => {
  const { hourlyAgorotFor } = await import("@/lib/payments/pricing-db");
  const { roomPriceMultiplier, regularPriceAgorot } = await import("@/lib/payments/pricing");
  const p = { hourlyAgorot: 7500, workshopHourlyAgorot: 15000 };
  assert.equal(hourlyAgorotFor(p, "ROOM1_2"), 15000);
  assert.equal(hourlyAgorotFor(p, "ROOM1"), 7500);
  assert.equal(hourlyAgorotFor(p, "ROOM4"), 7500);
  assert.equal(hourlyAgorotFor(p, "WORKSHOP"), 15000);
  assert.equal(roomPriceMultiplier("ROOM1_2"), 2);
  assert.equal(regularPriceAgorot(60, hourlyAgorotFor(p, "ROOM1_2")), 2 * regularPriceAgorot(60, hourlyAgorotFor(p, "ROOM1")));
  // שינוי מחיר במסד משפיע מיד גם על 1+2 (אין קבוע קשיח)
  assert.equal(hourlyAgorotFor({ ...p, hourlyAgorot: 8000 }, "ROOM1_2"), 16000);
});

test("קפסולה 1+2: שעת שכירות מנכה שעתיים מהיתרה, ומשמרת במחיר כפול; חדרים אחרים ללא שינוי", async () => {
  const { balanceMinutesFor } = await import("@/lib/payments/pricing");
  const { windowPriceFor } = await import("@/lib/shifts/windows");
  assert.equal(balanceMinutesFor("ROOM1_2", 60), 120);
  assert.equal(balanceMinutesFor("ROOM1", 60), 60);
  assert.equal(balanceMinutesFor("WORKSHOP", 60), 60);
  const w = { monthlyPriceAgorot: 48000, workshopMonthlyPriceAgorot: 96000 };
  assert.equal(windowPriceFor(w, "ROOM1_2"), 96000);
  assert.equal(windowPriceFor(w, "ROOM3"), 48000);
  assert.equal(windowPriceFor(w, "WORKSHOP"), 96000);
});
