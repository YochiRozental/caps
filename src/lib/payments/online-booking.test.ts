import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import {
  assertAdminBookingPaymentAllowed,
  assertOnlineBookingPaymentAllowed,
  isAdminBookingCardPaymentAvailable,
  isOnlineBookingPaymentEnabled,
} from "@/lib/payments/online-scope";
import { parseReturnPaymentId } from "@/lib/payments/embedded-checkout";
import { PaymentFlowError } from "@/lib/payments/shared";
import { refundReasonLabel } from "@/lib/finance/refund-reasons";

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

  test("תנאי purpose: Matches pattern ^(PACKAGE|BOOKING)$ בלבד, בקבוצה אחת (כמו שהוגדר בפועל ב-Make)", () => {
    assert.equal(groups.length, 1);
    const c = groups[0].find((x) => x.a === "{{1.purpose}}");
    assert.equal(c?.o, "text:pattern");
    assert.equal(c?.b, "^(PACKAGE|BOOKING)$");
    const re = new RegExp(c!.b);
    for (const ok of ["PACKAGE", "BOOKING"]) assert.ok(re.test(ok), ok);
    for (const bad of ["package", "BOOKINGX", "XPACKAGE", "DEBT", "SESSION", "", "PACKAGE|BOOKING"]) assert.ok(!re.test(bad), bad);
  });

  test("שאר תנאי האימות נשארו (diagnostic, test, ILS, שדות חובה)", () => {
    const text = JSON.stringify(groups[0]);
    for (const must of ["diagnostic", "1.test", "ILS", "1.reference", "1.idempotencyKey", "1.description", "1.fullName", "1.phone", "1.amount", "1.returnUrl"]) {
      assert.ok(text.includes(must), must);
    }
  });

  test("תרחישי האימות וה-approve אינם מסננים לפי purpose (תואמים ל-BOOKING ללא שינוי)", () => {
    for (const f of ["2-grow-verify-payment", "3-grow-approve-transaction", "3-grow-approve-transaction.sandbox-v2"]) {
      // ה-sandbox-v2 הוא ייצוא מקומי בלבד (לא ב-git) — לא קיים ב-CI, ולכן מדלגים עליו כשחסר.
      const path = `make/${f}.blueprint.json`;
      if (f.endsWith(".sandbox-v2") && !existsSync(path)) continue;
      const text = readFileSync(path, "utf8");
      assert.ok(!/1\.purpose|PACKAGE|BOOKING/.test(text), f);
    }
  });
});

describe("סיבות החזר ידני בעברית", () => {
  test("כל קוד סיבה שהשרת יוצר מוצג בעברית; טקסט חופשי נשמר; ריק נשאר ריק", () => {
    const src = readFileSync("src/lib/payments/booking-payment.ts", "utf8");
    const codes = new Set(
      src.split("\n").filter((l) => /reason: /.test(l) && /refund|duplicate/.test(l)).flatMap((l) => [...l.matchAll(/"([a-z][a-z_0-9]{8,})"/g)].map((m) => m[1])),
    );
    assert.ok(codes.size >= 5, [...codes].join());
    for (const c of codes) assert.match(refundReasonLabel(c), /[א-ת]/, c);
    assert.equal(refundReasonLabel("החזר לבקשת הלקוחה"), "החזר לבקשת הלקוחה");
    assert.equal(refundReasonLabel(null), "");
  });
});

describe("דגל נפרד לתשלום באשראי בהזמנה ידנית של מנהל", () => {
  const make = { name: "make-grow" };

  test("כבוי כברירת מחדל, ורק true בדיוק מפעיל", () => {
    for (const value of [undefined, "", "false", "1", "TRUE", " true"]) {
      assert.throws(() => assertAdminBookingPaymentAllowed(make, { ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED: value }), PaymentFlowError, String(value));
      assert.equal(isAdminBookingCardPaymentAvailable(make, { ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED: value }), false);
    }
    assert.doesNotThrow(() => assertAdminBookingPaymentAllowed(make, { ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED: "true" }));
    assert.equal(isAdminBookingCardPaymentAvailable(make, { ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED: "true" }), true);
    assert.doesNotThrow(() => assertAdminBookingPaymentAllowed({ name: "mock" }, {}));
  });

  test("הדגלים בלתי תלויים: דגל הלקוחות לא מתיר מנהל, ודגל המנהל לא מתיר לקוחות", () => {
    assert.throws(() => assertAdminBookingPaymentAllowed(make, { ONLINE_BOOKING_PAYMENT_ENABLED: "true" }), PaymentFlowError);
    assert.throws(() => assertOnlineBookingPaymentAllowed(make, { ONLINE_ADMIN_BOOKING_PAYMENT_ENABLED: "true" }), PaymentFlowError);
  });
});
