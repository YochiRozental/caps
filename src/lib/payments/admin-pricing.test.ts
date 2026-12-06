import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { AdminPricingError, computeAdminPrice, parseAdminPricing, QUICK_DISCOUNT_PERCENTS } from "@/lib/payments/admin-pricing";

describe("תמחור מנהל להזמנה ידנית (חישוב טהור)", () => {
  test("מחיר רגיל: אין שינוי (null)", () => {
    assert.equal(computeAdminPrice(7500, { mode: "REGULAR" }), null);
  });

  test("כפתורי ההנחה המהירים מחשבים נכון מ-75 ₪", () => {
    const expected: Record<number, number> = { 5: 7125, 10: 6750, 15: 6375, 20: 6000, 25: 5625, 30: 5250, 50: 3750 };
    assert.deepEqual([...QUICK_DISCOUNT_PERCENTS], [5, 10, 15, 20, 25, 30, 50]);
    for (const p of QUICK_DISCOUNT_PERCENTS) {
      const r = computeAdminPrice(7500, { mode: "PERCENT", percent: p })!;
      assert.equal(r.finalAgorot, expected[p], `${p}%`);
      assert.equal(r.discountAgorot + r.finalAgorot, 7500);
      assert.equal(r.discountBp, p * 100);
    }
  });

  test("אחוז מותאם אישית: עיגול לאגורה, ועד שתי ספרות אחרי הנקודה", () => {
    const r = computeAdminPrice(7500, { mode: "PERCENT", percent: 12.5 })!;
    assert.equal(r.discountAgorot, 938);
    assert.equal(r.finalAgorot, 6562);
    assert.equal(computeAdminPrice(7500, { mode: "PERCENT", percent: 0.01 })!.discountAgorot, 1);
    assert.throws(() => computeAdminPrice(7500, { mode: "PERCENT", percent: 12.345 }), AdminPricingError);
  });

  test("מחיר סופי ידני: שווה למחיר הרגיל מותר, מעליו או מתחת ל-₪1 לא", () => {
    const r = computeAdminPrice(7500, { mode: "MANUAL", finalAgorot: 5000 })!;
    assert.deepEqual(r, { mode: "MANUAL", listAgorot: 7500, finalAgorot: 5000, discountAgorot: 2500, discountBp: null });
    assert.equal(computeAdminPrice(7500, { mode: "MANUAL", finalAgorot: 7500 })!.discountAgorot, 0);
    assert.equal(computeAdminPrice(7500, { mode: "MANUAL", finalAgorot: 100 })!.finalAgorot, 100);
    for (const bad of [7501, 99, 0, -100, 5000.5, Number.NaN, Infinity]) {
      assert.throws(() => computeAdminPrice(7500, { mode: "MANUAL", finalAgorot: bad }), AdminPricingError, String(bad));
    }
  });

  test("אחוז לא תקין: 0, 100, שלילי, NaN, ואחוז שמוריד מתחת ל-₪1", () => {
    for (const bad of [0, 100, 101, -1, Number.NaN, Infinity]) {
      assert.throws(() => computeAdminPrice(7500, { mode: "PERCENT", percent: bad }), AdminPricingError, String(bad));
    }
    assert.throws(() => computeAdminPrice(150, { mode: "PERCENT", percent: 50 }), AdminPricingError);
  });

  test("מחיר רגיל לא תקין נדחה", () => {
    assert.throws(() => computeAdminPrice(0, { mode: "MANUAL", finalAgorot: 100 }), AdminPricingError);
  });

  test("ניתוח גוף בקשה לא מהימן", () => {
    assert.deepEqual(parseAdminPricing(undefined), { mode: "REGULAR" });
    assert.deepEqual(parseAdminPricing(null), { mode: "REGULAR" });
    assert.deepEqual(parseAdminPricing({ mode: "MANUAL", finalAgorot: 5000, expectedFinalAgorot: 5000 }), { mode: "MANUAL", finalAgorot: 5000 });
    assert.deepEqual(parseAdminPricing({ mode: "PERCENT", percent: 10 }), { mode: "PERCENT", percent: 10 });
    for (const bad of ["x", 5, { mode: "MANUAL" }, { mode: "MANUAL", finalAgorot: "5000" }, { mode: "PERCENT", percent: "10" }, { mode: "FREE" }]) {
      assert.throws(() => parseAdminPricing(bad), AdminPricingError, JSON.stringify(bad));
    }
  });
});
