import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { assertOnlineBookingPaymentAllowed, isOnlineBookingPaymentEnabled } from "@/lib/payments/online-scope";
import { parseReturnPaymentId } from "@/lib/payments/embedded-checkout";
import { PaymentFlowError } from "@/lib/payments/shared";

describe("תשלום מקוון להזמנה: דגל ההפעלה", () => {
  const make = { name: "make-grow" };

  test("כבוי כברירת מחדל: ספק אמיתי נחסם, וכל ערך שאינו true בדיוק נשאר חסום", () => {
    for (const value of [undefined, "", "false", "1", "TRUE", "yes", " true"]) {
      assert.equal(isOnlineBookingPaymentEnabled({ ONLINE_BOOKING_PAYMENT_ENABLED: value }), false, String(value));
      assert.throws(() => assertOnlineBookingPaymentAllowed(make, { ONLINE_BOOKING_PAYMENT_ENABLED: value }), PaymentFlowError);
    }
  });

  test("הדגל true מתיר, וספק הבדיקות (mock) אינו מוגבל בכל מצב", () => {
    assert.doesNotThrow(() => assertOnlineBookingPaymentAllowed(make, { ONLINE_BOOKING_PAYMENT_ENABLED: "true" }));
    assert.doesNotThrow(() => assertOnlineBookingPaymentAllowed({ name: "mock" }, {}));
  });
});

describe("כתובת החזרה מ-Grow להזמנה", () => {
  test("Grow מוסיף '&response=success' לנתיב: נקרא רק מזהה ההזמנה", () => {
    assert.equal(parseReturnPaymentId("cm9abc123def456ghi789jkl0m&response=success&cField1=x"), "cm9abc123def456ghi789jkl0m");
    assert.equal(parseReturnPaymentId("cm9abc123def456ghi789jkl0m%26response%3Dsuccess"), "cm9abc123def456ghi789jkl0m");
    assert.equal(parseReturnPaymentId("cm9abc123def456ghi789jkl0m"), "cm9abc123def456ghi789jkl0m");
    assert.equal(parseReturnPaymentId("short"), null);
    assert.equal(parseReturnPaymentId("../../etc"), null);
  });
});

describe("blueprint תרחיש 1: פילטר היצירה", () => {
  type Cond = { a: string; b: string; o: string };
  const bp = JSON.parse(readFileSync("make/1-grow-create-payment-link.blueprint.json", "utf8"));
  const groups: Cond[][] = bp.flow[1].routes[0].flow[0].filter.conditions;
  const purposeOf = (g: Cond[]) => g.find((c) => c.a === "{{1.purpose}}")?.b;

  test("שתי קבוצות OR מפורשות: PACKAGE ו-BOOKING בלבד", () => {
    assert.deepEqual(groups.map(purposeOf), ["PACKAGE", "BOOKING"]);
  });

  test("כל שאר תנאי האימות זהים בשתי הקבוצות (diagnostic, test, ILS, שדות חובה)", () => {
    const strip = (g: Cond[]) => g.filter((c) => c.a !== "{{1.purpose}}");
    assert.deepEqual(strip(groups[0]), strip(groups[1]));
    const text = JSON.stringify(strip(groups[0]));
    for (const must of ["diagnostic", "1.test", "ILS", "1.reference", "1.idempotencyKey", "1.description", "1.fullName", "1.phone", "1.amount", "1.returnUrl"]) {
      assert.ok(text.includes(must), must);
    }
  });

  test("תרחישי האימות וה-approve אינם מסננים לפי purpose (תואמים ל-BOOKING ללא שינוי)", () => {
    for (const f of ["2-grow-verify-payment", "3-grow-approve-transaction", "3-grow-approve-transaction.sandbox-v2"]) {
      const text = readFileSync(`make/${f}.blueprint.json`, "utf8");
      assert.ok(!/1\.purpose|PACKAGE|BOOKING/.test(text), f);
    }
  });
});
