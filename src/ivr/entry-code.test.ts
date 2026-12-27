import { test } from "node:test";
import assert from "node:assert/strict";
import { spokenEntryCode } from "./entry-code";

test("קוד הכניסה מוקרא תו אחר תו, כולל אפסים מובילים, סולמית וכוכבית", () => {
  assert.equal(spokenEntryCode("007#*1"), "0, 0, 7, סולמית, כוכבית, 1");
});
