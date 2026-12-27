import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { assertOnlineShiftPaymentAllowed, isOnlineShiftPaymentEnabled, isOnlineShiftPurchaseAvailable } from "@/lib/payments/online-scope";

describe("דגל רכישת משמרת מקוונת (ONLINE_SHIFT_PAYMENT_ENABLED)", () => {
  test("כבוי כברירת מחדל מול ספק אמיתי; רק 'true' מפעיל; ספק הבדיקות אינו מוגבל", () => {
    assert.equal(isOnlineShiftPaymentEnabled({}), false);
    assert.equal(isOnlineShiftPaymentEnabled({ ONLINE_SHIFT_PAYMENT_ENABLED: "1" }), false);
    assert.equal(isOnlineShiftPurchaseAvailable({ name: "make-grow" }, {}), false);
    assert.equal(isOnlineShiftPurchaseAvailable({ name: "make-grow" }, { ONLINE_SHIFT_PAYMENT_ENABLED: "true" }), true);
    assert.equal(isOnlineShiftPurchaseAvailable({ name: "mock" }, {}), true);
    assert.throws(() => assertOnlineShiftPaymentAllowed({ name: "make-grow" }, {}), /אינה זמינה/);
    assert.doesNotThrow(() => assertOnlineShiftPaymentAllowed({ name: "make-grow" }, { ONLINE_SHIFT_PAYMENT_ENABLED: "true" }));
  });

  test("הדגלים האחרים אינם מפעילים רכישת משמרת, ודגל המשמרת אינו מפעיל כרטיסיות או הזמנות", () => {
    assert.equal(isOnlineShiftPurchaseAvailable({ name: "make-grow" }, { ONLINE_BOOKING_PAYMENT_ENABLED: "true", SHIFTS_ENABLED: "true" }), false);
  });
});
