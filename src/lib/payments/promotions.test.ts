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
  usageLimit: "INTRO",
  startDate: null,
  endDate: null,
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

const yes = () => true;
const no = () => false;

test("זכאות: כבוי, יעד לא מתאים או מימוש שנוצל - אין הנחה; פרסום אינו משפיע", () => {
  const booking = { booking: true } as const;
  assert.deepEqual(bestDiscount([promo({ active: false })], booking, 7500, yes), NO_DISCOUNT);
  assert.deepEqual(bestDiscount([promo()], booking, 7500, no), NO_DISCOUNT);
  assert.deepEqual(bestDiscount([promo()], { cardId: "regular-10" }, 30000, yes), NO_DISCOUNT);
  assert.deepEqual(bestDiscount([promo({ appliesToBooking: false })], booking, 7500, yes), NO_DISCOUNT);
  assert.equal(bestDiscount([promo({ published: false })], booking, 7500, yes).discountAgorot, 1875);
  assert.equal(bestDiscount([promo({ usageLimit: "UNLIMITED" })], booking, 7500, no).discountAgorot, 1875);
});

test("אין צבירה: ההנחה הגדולה זוכה, ובשוויון ללא הגבלה, אחר כך חד-פעמי למבצע, ולבסוף היכרות", () => {
  const once = promo({ id: "once", usageLimit: "ONCE" });
  const free = promo({ id: "free", usageLimit: "UNLIMITED" });
  const pick = (list: Promotion[]) => bestDiscount(list, { booking: true }, 7500, yes);
  assert.equal(pick([promo(), promo({ id: "big", discountValue: 40 })]).promotionId, "big");
  assert.equal(pick([promo(), once]).promotionId, "once");
  assert.equal(pick([once, free, promo()]).promotionId, "free");
  assert.deepEqual([pick([once]).discountOnce, pick([once]).discountPromoOnce], [false, true]);
});

test("אימות קלט", () => {
  assert.equal(validatePromotion(promo()), null);
  assert.ok(validatePromotion(promo({ discountValue: 100 })));
  assert.ok(validatePromotion(promo({ discountType: "AMOUNT", discountValue: NaN })));
  assert.ok(validatePromotion(promo({ appliesToBooking: false, cardIds: [] })));
  assert.ok(validatePromotion(promo({ title: " " })));
  assert.equal(validatePromotion(promo({ startDate: "2026-12-01", endDate: "2026-12-01" })), null);
  assert.ok(validatePromotion(promo({ startDate: "2026-12-02", endDate: "2026-12-01" })));
  assert.ok(validatePromotion(promo({ endDate: "2026-02-30" })));
});
