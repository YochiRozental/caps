import assert from "node:assert/strict";
import { test } from "node:test";
import { safeInternalPath } from "@/lib/safe-path";

test("נתיבים פנימיים תקינים עוברים (כולל query ו-hash)", () => {
  for (const p of ["/booking", "/booking/checkout/abc", "/profile?x=1#y", "/complete-profile?next=%2Fbooking"]) {
    assert.equal(safeInternalPath(p, "/f"), p);
  }
});

test("כתובות חיצוניות ובלתי תקינות נדחות", () => {
  for (const p of ["https://evil.com", "http://evil.com/x", "//evil.com", "///evil.com", "/\\evil.com", "/\\/evil.com","/\t/evil.com", "/\n/evil.com", "javascript:alert(1)", "evil.com", "", null, undefined, "\\\\evil.com", "/\u0000"]) {
    assert.equal(safeInternalPath(p as string | null | undefined, "/f"), "/f", String(p));
  }
});
