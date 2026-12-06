import { test } from "node:test";
import assert from "node:assert/strict";
import { ltrIsolate, renderEmailHtml, renderTextEmail, textToParagraphs } from "@/lib/email-template";

test("מסמך HTML: lang=he, dir=rtl ויישור לימין", () => {
  const html = renderTextEmail("כותרת", "שלום דנה,\n\nגוף ההודעה");
  assert.match(html, /<html lang="he" dir="rtl"/);
  assert.match(html, /<body dir="rtl"[^>]*text-align: right/);
  assert.match(html, /<p dir="rtl" style="[^"]*text-align: right/);
  assert.match(html, /<title>כותרת<\/title>/);
});

test("אימייל, טלפון וקישור נעטפים ב-LTR; עברית לא", () => {
  const out = ltrIsolate("אימייל: dana@example.com, טלפון: 050-123-4567 וגם https://caps.co.il/reset?t=1.");
  assert.match(out, /<span dir="ltr"[^>]*>dana@example\.com<\/span>/);
  assert.match(out, /<span dir="ltr"[^>]*>050-123-4567<\/span>/);
  assert.match(out, /<span dir="ltr"[^>]*>https:\/\/caps\.co\.il\/reset\?t=1<\/span>\./);
  assert.ok(!out.includes('dir="ltr">אימייל'));
});

test("תוכן משתמש עובר escape (אין הזרקת HTML)", () => {
  const out = textToParagraphs("<script>alert(1)</script> & \"x\"");
  assert.ok(!out.includes("<script>"));
  assert.match(out, /&lt;script&gt;/);
});

test("שורות חדשות: פסקאות ו-<br>", () => {
  const out = textToParagraphs("א\nב\n\nג");
  assert.equal((out.match(/<p /g) ?? []).length, 2);
  assert.match(out, /א<br>ב/);
});

test("כפתור: קישור, escape וכתובת גיבוי ב-LTR", () => {
  const html = renderEmailHtml({ title: "t", bodyHtml: "", button: { label: "לחץ", url: "https://x.co/?a=1&b=2" } });
  assert.match(html, /href="https:\/\/x\.co\/\?a=1&amp;b=2"/);
  assert.match(html, /<span dir="ltr"[^>]*>https:\/\/x\.co\/\?a=1&amp;b=2<\/span>/);
});
