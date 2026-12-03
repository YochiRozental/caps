import { test } from "node:test";
import assert from "node:assert/strict";
import { validateUploadedAsset } from "@/lib/gallery/validate-asset";
import { MAX_IMAGE_BYTES } from "@/lib/gallery/validate-image";

test("נכס תקין עובר", () => {
  assert.equal(validateUploadedAsset({ bytes: 1000, format: "jpg" }), null);
  assert.equal(validateUploadedAsset({ bytes: MAX_IMAGE_BYTES, format: "webp" }), null);
});

test("נכס גדול מ-8MB נדחה", () => {
  assert.match(validateUploadedAsset({ bytes: MAX_IMAGE_BYTES + 1, format: "png" }) ?? "", /8MB/);
});

test("נכס ריק או פורמט לא מותר נדחים", () => {
  assert.ok(validateUploadedAsset({ bytes: 0, format: "jpg" }));
  assert.ok(validateUploadedAsset({ bytes: 10, format: "svg" }));
  assert.ok(validateUploadedAsset({ bytes: 10, format: "pdf" }));
});
