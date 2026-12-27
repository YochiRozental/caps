import { test } from "node:test";
import assert from "node:assert/strict";
import { bookingPaymentState, packagePaymentState, shiftPaymentState, type BookingPaymentInput } from "@/lib/admin/payment-state";

const now = Date.parse("2026-12-23T10:00:00Z");
const base: BookingPaymentInput = { status: "CONFIRMED", paymentStatus: "NOT_REQUIRED", holdExpiresAt: null, paidCashAgorot: 0, paidFromBalanceMinutes: 0, isSession: false, debts: [], refunds: [] };
const label = (p: Partial<BookingPaymentInput>) => bookingPaymentState({ ...base, ...p }, now).label;

test("הזמנה: החזקה פעילה מול החזקה שפגה", () => {
  assert.equal(label({ status: "PENDING_PAYMENT", holdExpiresAt: "2026-12-23T10:05:00Z" }), "ממתינה לתשלום");
  assert.equal(label({ status: "PENDING_PAYMENT", holdExpiresAt: "2026-12-23T09:59:00Z" }), "ההחזקה פגה, לא שולם");
});

test("הזמנה: חוב פתוח נקרא תשלום דחוי, גם כשחלק שולם", () => {
  assert.equal(label({ paidCashAgorot: 100, debts: [{ status: "OPEN", settlements: [] }] }), "חוב פתוח (תשלום דחוי)");
  assert.equal(label({ debts: [{ status: "PAID", settlements: [] }] }), "החוב שולם");
  assert.equal(label({ debts: [{ status: "WAIVED", settlements: [] }] }), "החוב נמחל");
});

test("הזמנה: כסף, יתרה, החזר ומשמרת", () => {
  assert.equal(label({ paidCashAgorot: 5000 }), "שולם");
  assert.equal(label({ paidCashAgorot: 5000, paidFromBalanceMinutes: 30 }), "שולם: כסף ויתרת שעות");
  assert.equal(label({ paidFromBalanceMinutes: 60 }), "שולם מיתרת שעות");
  assert.equal(label({ paidCashAgorot: 5000, refunds: [{ status: "PENDING" }] }), "החזר ממתין");
  assert.equal(label({ paidCashAgorot: 5000, refunds: [{ status: "SUCCEEDED" }] }), "הוחזר");
  assert.equal(label({ isSession: true }), "חלק ממשמרת");
  assert.equal(label({}), "ללא תשלום באתר");
});

test("כרטיסייה ומשמרת", () => {
  assert.equal(packagePaymentState("MANUAL_CASH", false).label, "שולם במזומן");
  assert.equal(packagePaymentState("ONLINE", true).label, "החזר ממתין");
  assert.equal(shiftPaymentState({ status: "PENDING", onlinePurchase: true, unpaidCharges: 0, unknownCharges: 0 }).label, "ממתינה לתשלום");
  assert.equal(shiftPaymentState({ status: "ACTIVE", onlinePurchase: true, unpaidCharges: 0, unknownCharges: 0 }).label, "שולם בעסקה אחת");
  assert.equal(shiftPaymentState({ status: "ACTIVE", onlinePurchase: false, unpaidCharges: 2, unknownCharges: 0 }).label, "יתרה פתוחה");
});
