import { test } from "node:test";
import assert from "node:assert/strict";
import { PASSWORD_MIN_LENGTH, passwordPolicyError } from "@/lib/password-policy";
import { adultDeclarationUpdate } from "@/lib/profile";
import { LOGIN_LIMITS, LOGIN_THROTTLE_POLICY, loginSubject } from "@/lib/login-throttle";

test("מדיניות סיסמאות: אורך מינימלי, חסימת סיסמאות נפוצות/רצפים/תו חוזר/אימייל", () => {
  assert.equal(PASSWORD_MIN_LENGTH, 10);
  assert.ok(passwordPolicyError("abcd1234"), "קצר מ-10");
  assert.ok(passwordPolicyError("password123"));
  assert.ok(passwordPolicyError("abababababab"), "תבנית חוזרת");
  assert.ok(passwordPolicyError("1234512345"));
  assert.ok(passwordPolicyError("Hakapsula"));
  assert.ok(passwordPolicyError("abc123"));
  assert.ok(passwordPolicyError("12345678"));
  assert.ok(passwordPolicyError("23456789"));
  assert.ok(passwordPolicyError("zzzzzzzz"));
  assert.ok(passwordPolicyError("Password"));
  assert.ok(passwordPolicyError("dana.levi.x", { email: "dana.levi.x@example.com" }));
  assert.ok(passwordPolicyError("x".repeat(129) + "y"));
  assert.equal(passwordPolicyError("קפסולה-2026!"), null);
  assert.equal(passwordPolicyError("correct horse battery"), null);
});

test("מדיניות סיסמאות ללקוח: מינימום 6 (גם 6 ספרות), בלי תקרה נמוכה, ועדיין חוסמת נפוצות; מנהל נשאר מחמיר", () => {
  const client = { role: "CLIENT" as const };
  assert.equal(passwordPolicyError("482915", client), null, "6 ספרות");
  assert.equal(passwordPolicyError("ab4k9z", client), null);
  assert.equal(passwordPolicyError("x".repeat(100) + "7", client), null, "ארוכה מתקבלת");
  assert.ok(passwordPolicyError("48291", client), "5 תווים");
  assert.ok(passwordPolicyError("123456", client), "נפוצה");
  assert.ok(passwordPolicyError("111111", client), "תו חוזר");
  assert.ok(passwordPolicyError("234567", client), "רצף");
  assert.ok(passwordPolicyError("qwerty", client), "נפוצה");
  assert.ok(passwordPolicyError("password", client));
  assert.ok(passwordPolicyError("x".repeat(129) + "y", client));
  assert.ok(passwordPolicyError("dana12", { ...client, email: "dana12@example.com" }), "זהה לשם המשתמש באימייל");
  // מנהל (או הקשר ללא תפקיד): ללא שינוי, מינימום 10
  assert.ok(passwordPolicyError("482915", { role: "ADMIN" }));
  assert.ok(passwordPolicyError("482915"));
  assert.equal(passwordPolicyError("correct horse battery", { role: "ADMIN" }), null);
});

test("הצהרת 18+ בהשלמת פרטים: חובה רק כשאין הצהרה מתועדת, ואינה נדרסת", () => {
  const now = new Date("2026-11-29T10:00:00Z");
  assert.deepEqual(adultDeclarationUpdate({ adultDeclaredAt: null }, undefined, now), { ok: false, error: "יש לאשר שאני בן/בת 18 ומעלה" });
  assert.equal(adultDeclarationUpdate({ adultDeclaredAt: null }, false, now).ok, false);
  assert.deepEqual(adultDeclarationUpdate({ adultDeclaredAt: null }, true, now), { ok: true, data: { adultDeclaredAt: now, adultDeclarationSource: "PROFILE" } });
  // כבר הוצהר (למשל בהרשמה): אין דרישה נוספת ואין דריסה של המועד המקורי
  assert.deepEqual(adultDeclarationUpdate({ adultDeclaredAt: new Date("2026-01-01") }, undefined, now), { ok: true, data: null });
});

test("הגבלת התחברות: מזהה החשבון נשמר כ-hash בלבד, לא תלוי רישיות/רווחים, ומדיניות חסימה סבירה", () => {
  const s = loginSubject(" Dana@Example.com ");
  assert.equal(s, loginSubject("dana@example.com"));
  assert.match(s, /^[0-9a-f]{64}$/);
  assert.ok(!s.includes("dana"));
  assert.ok(LOGIN_THROTTLE_POLICY.maxAttempts >= 5 && LOGIN_THROTTLE_POLICY.blockMinutes >= 10);
  // הצמד (אימייל+IP) שונה מהאימייל לבדו: נעילת חשבון מרחוק אינה אפשרית מ-IP אחד
  assert.ok(LOGIN_LIMITS.email.max > LOGIN_LIMITS.pair.max);
});
