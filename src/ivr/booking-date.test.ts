import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveDayMonth } from "@/ivr/flows/booking-date";
import { counted } from "@/ivr/say";

test("תאריך שעבר לא מועבר לשנה הבאה", () => {
  assert.deepEqual(resolveDayMonth("1512", "2026-12-16"), { past: true });
  assert.deepEqual(resolveDayMonth("1008", "2026-12-16"), { past: true });
  assert.deepEqual(resolveDayMonth("0103", "2026-03-02"), { past: true });
});

test("היום, עתיד בשנה הנוכחית ומעבר שנה", () => {
  assert.deepEqual(resolveDayMonth("1612", "2026-12-16"), { iso: "2026-12-16" });
  assert.deepEqual(resolveDayMonth("2011", "2026-01-05"), { iso: "2026-11-20" });
  assert.deepEqual(resolveDayMonth("0501", "2026-12-16"), { iso: "2027-01-05" });
  assert.deepEqual(resolveDayMonth("2902", "2027-12-16"), { iso: "2028-02-29" });
});

test("תאריך שאינו קיים", () => {
  assert.equal(resolveDayMonth("3102", "2026-12-16"), null);
  assert.equal(resolveDayMonth("0013", "2026-12-16"), null);
  assert.equal(resolveDayMonth("2902", "2026-03-10"), null);
});

test("יחיד ורבים", () => {
  assert.equal(counted(60, "תנוכה", "ינוכו"), "תנוכה שעה");
  assert.equal(counted(120, "תנוכה", "ינוכו"), "ינוכו שעתיים");
  assert.equal(counted(240, "תישאר", "יישארו"), "יישארו 4 שעות");
});
