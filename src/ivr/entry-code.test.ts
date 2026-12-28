import { test } from "node:test";
import assert from "node:assert/strict";
import { spokenEntryCode } from "./entry-code";
import { clean } from "./say";
import { entryCodeProblem } from "@/lib/entry-code-format";

test("קוד הכניסה מוקרא תו אחר תו, כולל אפסים מובילים, סולמית וכוכבית", () => {
  assert.equal(spokenEntryCode("007#*1"), "0, 0, 7, סולמית, כוכבית, 1");
});

test("אותיות באנגלית: גדולה וקטנה נאמרות בנפרד, וכל 52 האותיות נשמעות שונה זו מזו", () => {
  assert.equal(spokenEntryCode("aB0"), "אות קטנה אֵיי, אות גדולה בִּי, 0");
  const letters = [..."abcdefghijklmnopqrstuvwxyz"];
  const spoken = [...letters, ...letters.map((c) => c.toUpperCase())].map((c) => clean(spokenEntryCode(c)));
  assert.equal(clean(spokenEntryCode("aB")), spokenEntryCode("aB"));
  assert.equal(new Set(spoken).size, 52);
  // בלי לטינית, ובלי תווים שנמחקים לפני ההקראה
  for (const s of spoken) assert.doesNotMatch(s, /[A-Za-z'"׳״]/);
});

test("אימות הקוד: ספרות, אותיות באנגלית, # ו-* בלבד", () => {
  for (const ok of ["", "007", "aBzZ09#*", "a".repeat(20)]) assert.equal(entryCodeProblem(ok), null, ok);
  for (const bad of ["אב", "a b", "a-b", "é", "Ａ", "a".repeat(21)]) assert.ok(entryCodeProblem(bad), bad);
});
