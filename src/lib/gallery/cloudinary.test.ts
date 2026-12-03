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

import { galleryFolder, isOwnGalleryAsset } from "@/lib/gallery/cloudinary";

const PROD_ENV = { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "hakapsula.onrender.com" };
const STAGING_ENV = { NODE_ENV: "production", RENDER_EXTERNAL_HOSTNAME: "caps-staging-ppb1.onrender.com" };

test("תיקיית הגלריה: Production רק ב-Render, לא-Staging ו-NODE_ENV=production", () => {
  assert.equal(galleryFolder(PROD_ENV), "clinics-gallery");
});

test("תיקיית הגלריה: Staging, פיתוח מקומי, בדיקות והגדרה חסרה כולם בתיקיית ה-staging (ברירת מחדל בטוחה)", () => {
  assert.equal(galleryFolder(STAGING_ENV), "clinics-gallery-staging");
  assert.equal(galleryFolder({ NODE_ENV: "development" }), "clinics-gallery-staging");
  assert.equal(galleryFolder({ NODE_ENV: "production" }), "clinics-gallery-staging"); // בלי RENDER_EXTERNAL_HOSTNAME
  assert.equal(galleryFolder({ RENDER_EXTERNAL_HOSTNAME: "hakapsula.onrender.com" }), "clinics-gallery-staging"); // NODE_ENV חסר
  assert.equal(galleryFolder({}), "clinics-gallery-staging");
});

test("הרחבת מארחי Staging (STAGING_GATE_EXTRA_HOSTS) נשארת בתיקיית ה-staging", () => {
  const env = { ...PROD_ENV, STAGING_GATE_EXTRA_HOSTS: "hakapsula.onrender.com" };
  assert.equal(galleryFolder(env), "clinics-gallery-staging");
});

test("הפרדה: מזהה ונכס של Production נדחים ב-Staging ולהפך", () => {
  const prodId = newGalleryPublicId(PROD_ENV);
  const stagingId = newGalleryPublicId(STAGING_ENV);
  assert.match(prodId, /^clinics-gallery\/[a-f0-9]{32}$/);
  assert.match(stagingId, /^clinics-gallery-staging\/[a-f0-9]{32}$/);
  assert.ok(isValidGalleryPublicId(prodId, PROD_ENV));
  assert.ok(!isValidGalleryPublicId(prodId, STAGING_ENV));
  assert.ok(!isValidGalleryPublicId(stagingId, PROD_ENV));
  assert.ok(!isOwnGalleryAsset(prodId, STAGING_ENV));
  assert.ok(!isOwnGalleryAsset(stagingId, PROD_ENV));
});

test("מחיקה: נכס בפורמט ישן בתיקיית הסביבה מותר, אחר או עם .. נדחה", () => {
  assert.ok(isOwnGalleryAsset("clinics-gallery/legacyname123", PROD_ENV));
  assert.ok(!isOwnGalleryAsset("clinics-gallery/../x", PROD_ENV));
  assert.ok(!isOwnGalleryAsset("clinics-gallery-staging/abc", PROD_ENV)); // לא תחילית של Production
  assert.ok(!isOwnGalleryAsset("clinics-gallery/abc", STAGING_ENV));
  assert.ok(!isOwnGalleryAsset(undefined, PROD_ENV));
});

test("חתימה ב-Production חותמת על public_id בתיקיית Production", () => {
  process.env.CLOUDINARY_CLOUD_NAME = "demo";
  process.env.CLOUDINARY_API_KEY = "key";
  process.env.CLOUDINARY_API_SECRET = "topsecret";
  const s = createGalleryUploadSignature(PROD_ENV);
  assert.ok(s.publicId.startsWith("clinics-gallery/"));
  assert.ok(isValidGalleryPublicId(s.publicId, PROD_ENV));
});
