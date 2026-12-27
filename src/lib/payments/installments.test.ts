import { test } from "node:test";
import assert from "node:assert/strict";
import type { PrismaClient } from "@/generated/prisma/client";
import { InMemoryMockStore } from "@/lib/payments/mock-store";
import { MakeGrowPaymentProvider } from "@/lib/payments/make-provider";
import { installmentsText, maxPaymentsForAmount } from "@/lib/payments/installments";
import { discountFor } from "@/lib/payments/promotions";

const introDiscount = (agorot: number) => discountFor({ discountType: "PERCENT", discountValue: 25 }, agorot);

test("סכומי גבול באגורות: 49999, 50000, 50001, 99999, 100000, 100001", () => {
  assert.equal(maxPaymentsForAmount(49_999), 1);
  assert.equal(maxPaymentsForAmount(50_000), 1, "500 ₪ כולל: תשלום אחד");
  assert.equal(maxPaymentsForAmount(50_001), 2);
  assert.equal(maxPaymentsForAmount(99_999), 2);
  assert.equal(maxPaymentsForAmount(100_000), 3, "1,000 ₪ כולל: עד 3");
  assert.equal(maxPaymentsForAmount(100_001), 3);
});

test("ערכים לא תקינים או לא חיוביים: תשלום אחד", () => {
  for (const v of [0, -1, Number.NaN, Number.POSITIVE_INFINITY * -1]) assert.equal(maxPaymentsForAmount(v), 1);
});

test("הנחה: המדיניות נקבעת לפי הסכום הסופי אחרי ההנחה, לא לפי מחיר הרשימה", () => {
  const list = 120_000;
  const final = list - introDiscount(list); // 25%: 90,000
  assert.equal(maxPaymentsForAmount(list), 3);
  assert.equal(final, 90_000);
  assert.equal(maxPaymentsForAmount(final), 2);
  const small = 66_000;
  assert.equal(maxPaymentsForAmount(small), 2);
  assert.equal(maxPaymentsForAmount(small - introDiscount(small)), 1, "49,500 אחרי הנחה: תשלום אחד");
});

test("נוסח ללקוח: שומר אפשרות לתשלום אחד גם כשמותרת פריסה", () => {
  assert.equal(installmentsText(1), "תשלום אחד");
  assert.match(installmentsText(2), /תשלום אחד או פריסה לעד 2 תשלומים/);
  assert.match(installmentsText(3), /תשלום אחד או פריסה לעד 3 תשלומים/);
});

// ───── MakePaymentProvider: maxPayments נשלח לכרטיסיות ומשמרות בלבד, ולא להזמנות ─────
const db = { user: { findUnique: async () => ({ name: "דנה כהן", phone: "0501234567", email: "d@x.com" }) } } as unknown as PrismaClient;
async function sent(metadata: Record<string, string>, amountAgorot: number) {
  const bodies: Record<string, string>[] = [];
  const fetchImpl = (async (_u: string, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ url: "https://pay.grow.example/abc", processId: "1", processToken: "t" }), { status: 200 });
  }) as unknown as typeof fetch;
  const p = new MakeGrowPaymentProvider({ webhookUrl: "https://hook.eu1.make.com/x", apiKey: "k".repeat(32), environment: "sandbox", allowedCheckoutHosts: ["grow.example"], db, store: new InMemoryMockStore(), fetchImpl, timeoutMs: 500 });
  await p.createPaymentRequest({ amountAgorot, currency: "ILS", description: "d", idempotencyKey: `k:${Math.random()}`, customerRef: "u1", metadata });
  return bodies[0];
}

test("ספק Make: כרטיסייה ומשמרת שולחים maxPayments לפי הסכום הסופי; הזמנה לא שולחת", async () => {
  for (const [amount, want] of [[49_999, "1"], [50_000, "1"], [50_001, "2"], [99_999, "2"], [100_000, "3"], [100_001, "3"]] as const) {
    const pkg = await sent({ packageHours: "5", maxPayments: String(maxPaymentsForAmount(amount)) }, amount);
    assert.equal(pkg.purpose, "PACKAGE");
    assert.equal(pkg.maxPayments, want, `כרטיסייה ${amount}`);
    const shift = await sent({ shiftId: "s1", maxPayments: String(maxPaymentsForAmount(amount)) }, amount);
    assert.equal(shift.purpose, "SHIFT");
    assert.equal(shift.maxPayments, want, `משמרת ${amount}`);
  }
  const booking = await sent({ appointmentId: "a1" }, 150_000);
  assert.equal(booking.purpose, "BOOKING");
  assert.ok(!("maxPayments" in booking), "הזמנה רגילה: ללא maxPayments, ללא שינוי");
  // גם אם מטא-דאטה של הזמנה היה נושא maxPayments, הוא אינו נשלח
  const booking2 = await sent({ appointmentId: "a1", maxPayments: "3" }, 150_000);
  assert.ok(!("maxPayments" in booking2));
});
