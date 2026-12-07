import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalGenderError,
  bookingBlockBody,
  getMissingBookingDetails,
  profileFieldSchemas,
  type BookingDetails,
} from "@/lib/profile";

const FULL_DETAILS: BookingDetails = {
  firstName: "דנה",
  lastName: "כהן",
  phone: "0501234567",
  idNumber: "000000018",
  gender: "MALE",
};

test("getMissingBookingDetails: אין דרישת אשראי להזמנה — התשלום מתבצע בדף של Grow בלבד", () => {
  assert.deepEqual(getMissingBookingDetails(FULL_DETAILS), []);
  // שדות כרטיס ישנים (אם יגיעו מאובייקט כלשהו) אינם משפיעים על ההחלטה
  assert.deepEqual(getMissingBookingDetails({ ...FULL_DETAILS, cardLast4: null } as BookingDetails), []);
});

test("getMissingBookingDetails: משתמש בלי מגדר אינו יכול להזמין קליניקה (גם דרך ה-API, שבודק פונקציה זו)", () => {
  assert.deepEqual(getMissingBookingDetails(FULL_DETAILS), []); // כל הפרטים קיימים — אין חסר
  assert.deepEqual(
    getMissingBookingDetails({ ...FULL_DETAILS, gender: null }),
    ["gender"],
  );
  // מגדר הוא לא השדה היחיד שנבדק, אבל הוא נבדק גם כשכל שאר הפרטים תקינים
  const onlyGenderMissing = getMissingBookingDetails({
    ...FULL_DETAILS,
    gender: null,
  });
  assert.equal(onlyGenderMissing.length, 1);
  assert.equal(onlyGenderMissing[0], "gender");
});

test("profileFieldSchemas: מגדר אינו חלק מסכמת הפרופיל של הלקוח", () => {
  assert.equal("gender" in profileFieldSchemas, false);
});

test("bookingBlockBody: בלי מגדר — חסימה כללית שאינה חושפת את השדה; פרטים אחרים חסרים — PROFILE_INCOMPLETE בלי gender", () => {
  assert.equal(bookingBlockBody(FULL_DETAILS), null);
  const pending = bookingBlockBody({ ...FULL_DETAILS, gender: null });
  assert.equal(pending?.code, "ACCOUNT_SETUP_PENDING");
  assert.equal(JSON.stringify(pending).includes("gender"), false);
  const both = bookingBlockBody({ ...FULL_DETAILS, gender: null, phone: null });
  assert.equal(both?.code, "PROFILE_INCOMPLETE");
  assert.deepEqual(both?.missing, ["phone"]);
});

test("approvalGenderError: אישור לקוח מחייב מגדר תקין, בלי ברירת מחדל; מנהלים פטורים", () => {
  assert.ok(approvalGenderError({ role: "CLIENT", existingGender: null }));
  assert.ok(approvalGenderError({ role: "CLIENT", existingGender: null, incomingGender: "" }));
  assert.ok(approvalGenderError({ role: "CLIENT", existingGender: "MALE", incomingGender: "OTHER" }));
  assert.equal(approvalGenderError({ role: "CLIENT", existingGender: "MALE" }), null);
  assert.equal(approvalGenderError({ role: "CLIENT", existingGender: null, incomingGender: "FEMALE" }), null);
  assert.equal(approvalGenderError({ role: "ADMIN", existingGender: null }), null);
});
