import { test } from "node:test";
import assert from "node:assert/strict";
import { planTwelveSessions, sessionCounters, SESSIONS_TOTAL } from "@/lib/shifts/sessions-model";
import { weekdayOf } from "@/lib/shifts/calendar";

const open = () => null;

test("משמרת: 12 מפגשים שבועיים בשלוש קבוצות של 4, שלושה תשלומים במחיר קבוע (ללא חודשים קלנדריים)", () => {
  // 2027-03-01 הוא יום שני
  const plan = planTwelveSessions({ startDate: "2027-03-01", weekday: weekdayOf("2027-03-01"), groupPriceAgorot: 48000, closedReason: open, confirmedOn: "2027-02-20" });
  assert.equal(plan.sessions.length, SESSIONS_TOTAL);
  assert.deepEqual(plan.groups.map((g) => g.sessionDates.length), [4, 4, 4]);
  assert.deepEqual(plan.groups.map((g) => g.amountAgorot), [48000, 48000, 48000]);
  assert.equal(plan.totalAgorot, 144000);
  // תשלום מראש: הראשון באישור, השני/שלישי לפני המפגש הראשון בקבוצה
  assert.deepEqual(plan.groups.map((g) => g.dueDate), ["2027-02-20", "2027-03-29", "2027-04-26"]);
  assert.equal(plan.endDate, "2027-05-17");
  assert.equal(plan.postponed.length, 0);
});

test("חודש עם חמישה מועדים של היום הקבוע: התשלום עדיין מקנה 4 מפגשים בלבד, בלי מפגש חמישי בחינם ובלי שינוי מחיר", () => {
  // מרץ 2027: חמישה ימי שני (1, 8, 15, 22, 29)
  const plan = planTwelveSessions({ startDate: "2027-03-01", weekday: 1, groupPriceAgorot: 48000, closedReason: open });
  const march = plan.sessions.filter((s) => s.date.startsWith("2027-03"));
  assert.equal(march.length, 5);
  assert.deepEqual(plan.groups[0].sessionDates, ["2027-03-01", "2027-03-08", "2027-03-15", "2027-03-22"]);
  assert.equal(plan.groups[1].sessionDates[0], "2027-03-29"); // המופע החמישי בחודש פותח את הקבוצה השנייה
  assert.ok(plan.groups.every((g) => g.amountAgorot === 48000));
});

test("חג אחד: המועד נדחה, לא נספר כמפגש שנוצל, והמשמרת מתארכת בשבוע; עדיין 12 מפגשים זכאים", () => {
  const plan = planTwelveSessions({ startDate: "2027-03-01", weekday: 1, groupPriceAgorot: 48000, closedReason: (d) => (d === "2027-03-22" ? "חג" : null) });
  assert.equal(plan.sessions.length, 12);
  assert.deepEqual(plan.postponed, [{ date: "2027-03-22", reason: "חג" }]);
  assert.ok(!plan.sessions.some((s) => s.date === "2027-03-22"));
  assert.equal(plan.endDate, "2027-05-24"); // שבוע אחרי סיום ללא חגים (2027-05-17)
  // הדחייה מזיזה גם את מועד התשלום של הקבוצה הבאה (תמיד לפני המפגש הראשון שלה)
  assert.deepEqual(plan.groups[0].sessionDates, ["2027-03-01", "2027-03-08", "2027-03-15", "2027-03-29"]);
  assert.equal(plan.groups[1].dueDate, "2027-04-05");
});

test("מספר חגים (כולל רצופים): כל מועד שנדחה מאריך בשבוע, ובסך הכול בדיוק 12 מפגשים זכאים", () => {
  const closed = new Set(["2027-03-08", "2027-04-19", "2027-04-26", "2027-05-10"]);
  const plan = planTwelveSessions({ startDate: "2027-03-01", weekday: 1, groupPriceAgorot: 48000, closedReason: (d) => (closed.has(d) ? "חג" : null) });
  assert.equal(plan.sessions.length, 12);
  assert.equal(plan.postponed.length, 4);
  assert.equal(plan.endDate, "2027-06-14"); // 4 שבועות אחרי 2027-05-17
  assert.equal(new Set(plan.sessions.map((s) => s.date)).size, 12);
  assert.ok(plan.sessions.every((s) => !closed.has(s.date) && weekdayOf(s.date) === 1));
  assert.equal(plan.totalAgorot, 144000); // אין תוספת תשלום בגלל ההארכה
});

test("ספירת מפגשים: היעדרות לקוח נחשבת כנוצל, חריג מנהל ודחייה לא; ביטול מצד הקפסולה מחייב מפגש חלופי", () => {
  const c = sessionCounters([
    { state: "ATTENDED", past: true },
    { state: "ABSENT", past: true },
    { state: "ABSENT_EXCUSED", past: true },
    { state: "POSTPONED", past: true },
    { state: "CANCELLED_BY_CAPSULE", past: true },
    { state: "SCHEDULED", past: false },
  ]);
  assert.deepEqual(c, { used: 2, remaining: 10, replacementsOwed: 1 });
  const after = sessionCounters([{ state: "CANCELLED_BY_CAPSULE", past: true }, { state: "REPLACEMENT", past: true }]);
  assert.deepEqual(after, { used: 1, remaining: 11, replacementsOwed: 0 });
});

test("משמרת: אין מועד בשבת, וקלט לא תקין נדחה", () => {
  assert.throws(() => planTwelveSessions({ startDate: "2027-03-06", weekday: 6, groupPriceAgorot: 1, closedReason: open }));
  assert.throws(() => planTwelveSessions({ startDate: "not-a-date", weekday: 1, groupPriceAgorot: 1, closedReason: open }));
  assert.throws(() => planTwelveSessions({ startDate: "2027-03-01", weekday: 1, groupPriceAgorot: 1, closedReason: () => "סגור" }), /12 מועדים/);
});
