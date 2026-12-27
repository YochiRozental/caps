import { test } from "node:test";
import assert from "node:assert/strict";
import { bestDiscount, discountFor, validatePromotion, NO_DISCOUNT, type Promotion } from "@/lib/payments/promotions";

const promo = (patch: Partial<Promotion> = {}): Promotion => ({
  id: "intro",
  title: "שעת היכרות",
  badge: "",
  description: "",
  discountLabel: "הנחת היכרות",
  discountType: "PERCENT",
  discountValue: 25,
  appliesToBooking: true,
  cardIds: ["regular-5"],
  oncePerCustomer: true,
  active: true,
  published: true,
  ...patch,
});

test("אחוז: 25% מ-75 ₪, עם עיגול לאגורה", () => {
  assert.equal(discountFor(promo(), 7500), 1875);
  assert.equal(discountFor(promo(), 11250), 2813);
  assert.equal(discountFor(promo(), 0), 0);
});

test("סכום: לא יורד מתחת לשקל אחד לתשלום", () => {
  assert.equal(discountFor(promo({ discountType: "AMOUNT", discountValue: 2000 }), 7500), 2000);
  assert.equal(discountFor(promo({ discountType: "AMOUNT", discountValue: 9000 }), 7500), 7400);
});

test("זכאות: כבוי, יעד לא מתאים או הטבה חד-פעמית שנוצלה - אין הנחה; פרסום אינו משפיע", () => {
  const booking = { booking: true } as const;
  assert.deepEqual(bestDiscount([promo({ active: false })], booking, 7500, true), NO_DISCOUNT);
  assert.deepEqual(bestDiscount([promo()], booking, 7500, false), NO_DISCOUNT);
  assert.deepEqual(bestDiscount([promo()], { cardId: "regular-10" }, 30000, true), NO_DISCOUNT);
  assert.deepEqual(bestDiscount([promo({ appliesToBooking: false })], booking, 7500, true), NO_DISCOUNT);
  assert.equal(bestDiscount([promo({ published: false })], booking, 7500, true).discountAgorot, 1875);
});

test("אין צבירה: ההנחה הגדולה זוכה, ובשוויון המבצע שאינו חד-פעמי", () => {
  const big = promo({ id: "big", discountValue: 40, oncePerCustomer: false });
  const same = promo({ id: "same", oncePerCustomer: false });
  assert.equal(bestDiscount([promo(), big], { booking: true }, 7500, true).promotionId, "big");
  assert.deepEqual(bestDiscount([promo(), same], { booking: true }, 7500, true), { discountAgorot: 1875, promotionId: "same", discountLabel: "הנחת היכרות", discountOnce: false });
});

test("אימות קלט", () => {
  assert.equal(validatePromotion(promo()), null);
  assert.ok(validatePromotion(promo({ discountValue: 100 })));
  assert.ok(validatePromotion(promo({ discountType: "AMOUNT", discountValue: NaN })));
  assert.ok(validatePromotion(promo({ appliesToBooking: false, cardIds: [] })));
  assert.ok(validatePromotion(promo({ title: " " })));
});
