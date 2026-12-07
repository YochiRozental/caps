import { test } from "node:test";
import assert from "node:assert/strict";
import { ltrIsolate, rtlPlainText, renderEmailHtml, renderTextEmail, textToParagraphs } from "@/lib/email-template";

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

test("כפתור: שורות נפרדות, רווח 12px, הסבר ואז כתובת LTR בשורה נפרדת, ורק בשימוש בכפתור", () => {
  const html = renderEmailHtml({ title: "t", bodyHtml: "", button: { label: "לחץ", url: "https://x.co/admin/users" } });
  const rows = html.match(/<tr>.*?<\/tr>/g)!.filter((r) => !r.includes("max-width"));
  const idx = (needle: string) => rows.findIndex((r) => r.includes(needle));
  assert.ok(idx("href=") >= 0 && idx("href=") < idx("height=\"12\"") && idx("height=\"12\"") < idx("אם הכפתור אינו נפתח") && idx("אם הכפתור אינו נפתח") < idx("dir=\"ltr\""));
  assert.match(rows[idx("height=\"12\"")], /height: 12px/);
  assert.ok(!rows[idx("אם הכפתור אינו נפתח")].includes("https://x.co"), "הכתובת בשורה נפרדת מהטקסט");
  assert.match(rows[idx("dir=\"ltr\"")], /<span dir="ltr"[^>]*>https:\/\/x\.co\/admin\/users<\/span>/);
  assert.ok(!renderEmailHtml({ title: "t", bodyHtml: "x" }).includes("אם הכפתור"));
});

test("מבנה: כל הטבלאות והתאים עם dir=rtl, align=right, direction ו-text-align", () => {
  const html = renderTextEmail("t", "שלום", { label: "לחץ", url: "https://x.co" });
  for (const tag of html.match(/<(table|td)\b[^>]*>/g) ?? []) {
    assert.match(tag, /dir="rtl"/, tag);
    assert.match(tag, /align="right"/, tag);
    assert.match(tag, /direction: rtl/, tag);
    assert.match(tag, /text-align: right/, tag);
  }
  assert.ok(!html.includes('align="center"'));
});

test("plain text: סימן RTL בתחילת שורות בעברית בלבד, בלי שינוי בתוכן", () => {
  const out = rtlPlainText("שם: דנה\n\nhello");
  assert.equal(out.replace(/‏/g, ""), "שם: דנה\n\nhello");
  assert.ok(out.startsWith("‏שם"));
  assert.equal(rtlPlainText("english only"), "english only");
});

test("עיצוב: רקע לבן אחיד בלי כרטיס, קו עליון דק, שמות שדות מודגשים", () => {
  const html = renderTextEmail("t", "שם: דנה\nטלפון: 050-123-4567\n\nhttps://caps.co.il/x");
  assert.ok(!/f4f6f5|border-radius: 12px|border: 1px|box-shadow/.test(html));
  assert.ok(!html.includes("height: 3px") && !html.includes("#1f5f55; height"));
  assert.match(html, /<strong[^>]*>שם:<\/strong> דנה/);
  assert.match(html, /<strong[^>]*>טלפון:<\/strong> <span dir="ltr"/);
  assert.ok(!html.includes("<strong") || !/<strong[^>]*>https/.test(html));
});
