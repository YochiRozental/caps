import { test } from "node:test";
import assert from "node:assert/strict";
import { signCloudinaryParams } from "@/lib/gallery/cloudinary";

test("חתימה דטרמיניסטית: אותם פרמטרים ואותו סוד -> אותה חתימה", () => {
  const a = signCloudinaryParams({ folder: "x", timestamp: 123 }, "secret");
  const b = signCloudinaryParams({ folder: "x", timestamp: 123 }, "secret");
  assert.equal(a, b);
});

test("חתימה היא SHA-1 הקסדצימלי (40 תווים)", () => {
  const sig = signCloudinaryParams({ public_id: "abc", timestamp: 123 }, "secret");
  assert.match(sig, /^[0-9a-f]{40}$/);
});

test("סדר המפתחות באובייקט לא משפיע על החתימה (ממוין לפני החיתום)", () => {
  const a = signCloudinaryParams({ timestamp: 123, folder: "x" }, "secret");
  const b = signCloudinaryParams({ folder: "x", timestamp: 123 }, "secret");
  assert.equal(a, b);
});

test("שינוי בפרמטר אחד משנה את החתימה", () => {
  const a = signCloudinaryParams({ public_id: "abc", timestamp: 123 }, "secret");
  const b = signCloudinaryParams({ public_id: "abcd", timestamp: 123 }, "secret");
  assert.notEqual(a, b);
});

test("שינוי בסוד משנה את החתימה", () => {
  const a = signCloudinaryParams({ public_id: "abc", timestamp: 123 }, "secret1");
  const b = signCloudinaryParams({ public_id: "abc", timestamp: 123 }, "secret2");
  assert.notEqual(a, b);
});

import {
  createGalleryUploadSignature,
  isValidGalleryPublicId,
  newGalleryPublicId,
} from "@/lib/gallery/cloudinary";

test("public_id נוצר בשרת, ייחודי ותקין", () => {
  const a = newGalleryPublicId();
  const b = newGalleryPublicId();
  assert.notEqual(a, b);
  assert.ok(isValidGalleryPublicId(a));
});

test("public_id לא תקין נדחה (נתיב חיצוני, תווים מסוכנים, סוג שגוי)", () => {
  for (const bad of ["", "clinics-gallery/abc", "other/" + "a".repeat(32), "clinics-gallery/../" + "a".repeat(32), null, 5, "clinics-gallery/" + "A".repeat(32)]) {
    assert.equal(isValidGalleryPublicId(bad), false);
  }
});

test("חתימת העלאה: חתומה על public_id, overwrite=false ו-allowed_formats; הסוד לא נחשף", () => {
  process.env.CLOUDINARY_CLOUD_NAME = "demo";
  process.env.CLOUDINARY_API_KEY = "key";
  process.env.CLOUDINARY_API_SECRET = "topsecret";
  const s = createGalleryUploadSignature();
  assert.equal(s.overwrite, "false");
  assert.equal(s.allowedFormats, "jpg,png,gif,webp");
  assert.ok(isValidGalleryPublicId(s.publicId));
  const expected = signCloudinaryParams(
    { allowed_formats: s.allowedFormats, overwrite: "false", public_id: s.publicId, timestamp: s.timestamp },
    "topsecret",
  );
  assert.equal(s.signature, expected);
  assert.ok(!JSON.stringify(s).includes("topsecret"));
});
