import { test } from "node:test";
import assert from "node:assert/strict";
import { cloudinaryImageUrl, cloudinaryLoader } from "@/lib/gallery/cloudinary-loader";

const SRC = "https://res.cloudinary.com/demo/image/upload/v123/clinics-gallery/abc.jpg";

test("מוסיף w_, c_limit, q_auto ו-f_auto אחרי /upload/", () => {
  assert.equal(
    cloudinaryImageUrl(SRC, 640),
    "https://res.cloudinary.com/demo/image/upload/w_640,c_limit,q_auto,f_auto/v123/clinics-gallery/abc.jpg",
  );
});

test("מגביל רוחב מרבי", () => {
  assert.match(cloudinaryImageUrl(SRC, 3840), /w_2048,/);
});

test("כתובת שאינה Cloudinary לא משתנה", () => {
  assert.equal(cloudinaryImageUrl("https://example.com/a.jpg", 640), "https://example.com/a.jpg");
  assert.equal(cloudinaryLoader({ src: "/local.png", width: 100 }), "/local.png");
});
