import { test } from "node:test";
import assert from "node:assert/strict";
import { listPosition } from "@/ivr/engine";

test("ניווט ברשימה: ריקה, יחיד, ראשון, אמצעי ואחרון", () => {
  assert.deepEqual(listPosition(0, 0), { next: false, previous: false });
  assert.deepEqual(listPosition(0, 1), { next: false, previous: false });
  assert.deepEqual(listPosition(0, 3), { next: true, previous: false });
  assert.deepEqual(listPosition(1, 3), { next: true, previous: true });
  assert.deepEqual(listPosition(2, 3), { next: false, previous: true });
});
