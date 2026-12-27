import { test } from "node:test";
import assert from "node:assert/strict";
import { assertNotAboveShown, requireShownAmount } from "@/lib/payments/shown-amount";

test("סכום שאושר: חובה, מספר שלם, ותקרה לחיוב", () => {
  assert.equal(requireShownAmount(7500), 7500);
  for (const bad of [undefined, null, "7500", 75.5, -1, NaN, Infinity]) assert.throws(() => requireShownAmount(bad), { code: "PLAN_CHANGED" });
  assertNotAboveShown(7500, 7500);
  assertNotAboveShown(7500, 9000);
  assert.throws(() => assertNotAboveShown(7501, 7500), { code: "PLAN_CHANGED" });
});
