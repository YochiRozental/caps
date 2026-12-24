import { test } from "node:test";
import assert from "node:assert/strict";
import { activeRoomsBusy, availableDurations, bookingBlockReason, defaultStartMinutes, hasBookableStart, overlapsBusy, roomBusyOf, timeBlockReason, type BusyRange } from "@/lib/booking-availability";
import { renderMessage } from "@/lib/booking-messages";
import type { ResolvedDay } from "@/lib/opening-hours";
import { ADMIN_DURATION_OPTIONS, combineDateAndTime, DURATION_OPTIONS, isWebDuration, WEB_DURATION_OPTIONS } from "@/lib/slots";

const DATE = "2030-01-07"; // יום שני
const at = (time: string, date = DATE) => combineDateAndTime(date, time);
const busy = (from: string, to: string): BusyRange => ({ startTime: at(from).toISOString(), endTime: at(to).toISOString() });
const open = (from: number, to: number): ResolvedDay => ({
  source: "weekly",
  closed: false,
  note: null,
  windows: [{ startMinutes: from * 60, endMinutes: to * 60, activity: "BOYS" }],
});
const DAY = open(9, 14); // שעות התחלה אפשריות: 09:00–13:00
const FULL = [busy("09:00", "14:00")];

const reason = (over: Partial<Parameters<typeof timeBlockReason>[0]> & { hour?: number } = {}) => {
  const { hour = 9, ...rest } = over;
  return timeBlockReason({
    date: DATE,
    day: DAY,
    track: "BOYS",
    now: at("11:30"),
    startMinutes: hour * 60,
    roomBusy: [],
    otherRoomsBusy: null,
    ...rest,
  });
};

const PAST = renderMessage("PAST_TIME");
const OTHER_DATE = renderMessage("NO_ACTIVITY_DAY");
const OTHER_ROOM = renderMessage("ROOM_UNAVAILABLE");
const LOADING = renderMessage("HOURS_LOADING");

test("שעה שעברה: 'בחרו שעה מאוחרת יותר' רק כשנשארה שעה שאפשר להזמין", () => {
  assert.equal(reason(), PAST);
  assert.equal(reason({ hour: 12 }), null);
  // נשארה רק 13:00
  assert.equal(reason({ roomBusy: [busy("12:00", "13:00")] }), PAST);
});

test("כל שעות היום עברו: תאריך אחר, לא שעה אחרת (גם לשעה תקינה, שעברה או מחוץ לפעילות)", () => {
  for (const hour of [9, 13, 20]) assert.equal(reason({ now: at("13:30"), hour }), OTHER_DATE, String(hour));
  // אותו דבר לתאריך שכבר חלף (עמוד שנשאר פתוח אחרי חצות)
  assert.equal(reason({ now: at("00:05", "2030-01-08") }), OTHER_DATE);
});

test("השעה העגולה הנוכחית: זמינה רק עד תחילתה, כמו בשרת", () => {
  assert.equal(reason({ now: at("13:00"), hour: 13 }), null);
  assert.equal(reason({ now: new Date(at("13:00").getTime() + 1000), hour: 13 }), OTHER_DATE);
});

test("השעות שנותרו תפוסות בכל הקליניקות: תאריך אחר", () => {
  const roomBusy = [busy("12:00", "14:00")];
  for (const hour of [9, 12]) assert.equal(reason({ hour, roomBusy, otherRoomsBusy: [roomBusy, roomBusy] }), OTHER_DATE);
});

test("יום תפוס כולו (תאריך עתידי) בכל הקליניקות: תאריך אחר, לפני 'הקליניקה תפוסה'", () => {
  assert.equal(reason({ now: at("08:00", "2030-01-01"), roomBusy: FULL, otherRoomsBusy: [FULL, FULL] }), OTHER_DATE);
});

test("בקליניקה הנבחרת לא נשארה שעה אבל באחרת כן: קליניקה אחרת, לא שעה אחרת ולא תאריך אחר", () => {
  const roomBusy = [busy("12:00", "14:00")];
  assert.equal(reason({ roomBusy, otherRoomsBusy: [roomBusy, []] }), OTHER_ROOM);
  assert.equal(reason({ hour: 20, roomBusy, otherRoomsBusy: [[]] }), OTHER_ROOM);
  // שעה תפוסה שלא עברה: נשארת הודעת 'הקליניקה תפוסה' הקיימת (null כאן)
  assert.equal(reason({ hour: 12, roomBusy, otherRoomsBusy: [[]] }), null);
});

test("בזמן טעינת התפוסה לא ממליצים על שעה אחרת", () => {
  assert.equal(reason({ roomBusy: null }), LOADING);
  assert.equal(reason({ roomBusy: null, hour: 12 }), null);
  assert.equal(reason({ roomBusy: FULL }), LOADING);
  assert.equal(reason({ day: null }), LOADING);
  // כשהכול עבר אין צורך בתפוסת חדרים אחרים
  assert.equal(reason({ now: at("23:30"), otherRoomsBusy: null }), OTHER_DATE);
});

test("יום סגור, שבת ויום בלי פעילות: ההודעות הקיימות, גם כשהשעה שנבחרה כבר עברה", () => {
  const closed: ResolvedDay = { source: "exception", closed: true, note: "חג", windows: [] };
  assert.equal(reason({ day: closed }), renderMessage("DAY_CLOSED", "client", { note: "חג" }));
  assert.equal(reason({ day: closed, roomBusy: null }), renderMessage("DAY_CLOSED", "client", { note: "חג" }));
  assert.equal(
    reason({ date: "2030-01-05", now: at("11:30", "2030-01-05"), day: { ...closed, note: "יום שבת" } }),
    renderMessage("SHABBAT_CLOSED"),
  );
  assert.equal(reason({ day: { ...DAY, windows: [] } }), OTHER_DATE);
});

test("רק שעות המסלול של המשתמש נחשבות זמינות", () => {
  const mixed: ResolvedDay = {
    ...DAY,
    windows: [
      { startMinutes: 9 * 60, endMinutes: 11 * 60, activity: "BOYS" },
      { startMinutes: 15 * 60, endMinutes: 18 * 60, activity: "GIRLS" },
    ],
  };
  assert.equal(reason({ day: mixed }), OTHER_DATE);
  assert.equal(reason({ day: mixed, track: "GIRLS" }), PAST);
  assert.equal(hasBookableStart({ date: DATE, day: DAY, track: "GIRLS", now: at("08:00") }, []), false);
});

test("שעה מחוץ לפעילות כשיש שעות אחרות: ההודעה הקיימת", () => {
  assert.equal(reason({ hour: 20 }), renderMessage("OUTSIDE_HOURS"));
});

const state = (over: Partial<Parameters<typeof bookingBlockReason>[0]>): Parameters<typeof bookingBlockReason>[0] => ({
  signedOut: false,
  pendingApproval: null,
  roomInactive: false,
  dateDraftInvalid: false,
  timeReason: null,
  rangeError: null,
  autoStale: false,
  autoErrorText: null,
  conflict: false,
  profileIncomplete: false,
  error: null,
  ...over,
});

test("סדר הקדימויות בכל שילוב: לא מחובר, ממתין לאישור, ואז המועד", () => {
  for (const timeReason of [null, PAST, OTHER_DATE, OTHER_ROOM, LOADING]) {
    for (const conflict of [false, true]) {
      for (const dateDraftInvalid of [false, true]) {
        const base = { timeReason, conflict, dateDraftInvalid };
        const pending = { missingDetails: false };
        assert.equal(bookingBlockReason(state({ ...base, signedOut: true })), renderMessage("SIGNED_OUT"));
        assert.equal(bookingBlockReason(state({ ...base, signedOut: true, pendingApproval: pending })), renderMessage("SIGNED_OUT"));
        assert.equal(bookingBlockReason(state({ ...base, pendingApproval: pending })), renderMessage("AWAITING_APPROVAL"));
        assert.equal(
          bookingBlockReason(state({ ...base, pendingApproval: { missingDetails: true } })),
          renderMessage("AWAITING_APPROVAL_DETAILS"),
        );
        assert.equal(
          bookingBlockReason(state(base)),
          dateDraftInvalid ? renderMessage("SELECT_VALID_DATE") : (timeReason ?? (conflict ? renderMessage("ROOM_TAKEN") : null)),
        );
      }
    }
  }
});

test("אין שעות בתאריך קודם לבחירה אוטומטית, לתפוסה ולתשובת שרת", () => {
  const all = { timeReason: OTHER_DATE, autoStale: true, autoErrorText: "x", conflict: true, profileIncomplete: true, error: "y" };
  assert.equal(bookingBlockReason(state(all)), OTHER_DATE);
});

test("קליניקה מושבתת: נחסמת מיד, אחרי סיבות החשבון ולפני המועד; כשל בבחירה האוטומטית עדיין מוצג", () => {
  const roomInactive = true;
  for (const over of [{}, { dateDraftInvalid: true }, { timeReason: PAST }, { conflict: true }, { autoStale: true }, { error: "x" }]) {
    assert.equal(bookingBlockReason(state({ roomInactive, ...over })), OTHER_ROOM);
  }
  assert.equal(bookingBlockReason(state({ roomInactive, signedOut: true })), renderMessage("SIGNED_OUT"));
  assert.equal(bookingBlockReason(state({ roomInactive, pendingApproval: { missingDetails: false } })), renderMessage("AWAITING_APPROVAL"));
  assert.equal(bookingBlockReason(state({ roomInactive, autoErrorText: "אין קליניקה" })), "אין קליניקה");
  assert.equal(bookingBlockReason(state({ roomInactive: false })), null);
});

test("חלופות: רק קליניקה פעילה נחשבת; כשהפנויות היחידות מושבתות מוצע תאריך אחר", () => {
  const rooms = [{ key: "ROOM2", busy: [] as BusyRange[] }, { key: "ROOM3", busy: FULL }];
  const pick = (inactive: string[]) => reason({ roomBusy: FULL, otherRoomsBusy: activeRoomsBusy(rooms, inactive), hour: 12 });
  assert.equal(pick([]), null);
  assert.equal(reason({ roomBusy: FULL, otherRoomsBusy: activeRoomsBusy(rooms, []) }), OTHER_ROOM);
  assert.equal(pick(["ROOM2"]), OTHER_DATE);
  assert.equal(pick(["ROOM2", "ROOM3"]), OTHER_DATE);
});

// ברירת המחדל של שעת ההתחלה. הרגעים נתונים בהיסט מפורש של ישראל (חורף +02:00, קיץ +03:00),
// והתאריך הנבחר עתידי ולכן אף שעה בו אינה "עברה" — נבדק העיגול עצמו
const preferredAt = (instant: string, day: ResolvedDay | null = open(0, 24), date = DATE) =>
  defaultStartMinutes({ date, day, track: "BOYS", now: new Date(instant) }) / 60;

test("ברירת מחדל: השעה הנוכחית בשעון ישראל, בעיגול כלפי מעלה", () => {
  assert.equal(preferredAt("2029-12-20T09:43:00+02:00"), 10);
  assert.equal(preferredAt("2029-12-20T14:05:00+02:00"), 15);
  assert.equal(preferredAt("2029-12-20T16:00:00+02:00"), 16);
  assert.equal(preferredAt("2029-12-20T16:00:01+02:00"), 17);
});

test("ברירת מחדל: שעון קיץ וחורף, כולל יום המעבר", () => {
  assert.equal(preferredAt("2029-07-10T06:43:00Z"), 10); // 09:43 בקיץ
  assert.equal(preferredAt("2029-12-10T07:43:00Z"), 10); // 09:43 בחורף
  assert.equal(preferredAt("2029-03-23T01:30:00+02:00"), 2); // שעון קיץ מתחיל ב-02:00 (קופץ ל-03:00)
  assert.equal(preferredAt("2029-03-23T03:30:00+03:00"), 4);
});

test("ברירת מחדל מחוץ לשעות הפעילות: השעה האפשרית הקרובה ביותר", () => {
  assert.equal(preferredAt("2029-12-20T05:20:00+02:00", DAY), 9); // לפני הפתיחה
  assert.equal(preferredAt("2029-12-20T18:20:00+02:00", DAY), 13); // אחרי הסגירה, בתאריך עתידי
  const split: ResolvedDay = {
    ...DAY,
    windows: [
      { startMinutes: 8 * 60, endMinutes: 10 * 60, activity: "BOYS" },
      { startMinutes: 15 * 60, endMinutes: 18 * 60, activity: "BOYS" },
    ],
  };
  assert.equal(preferredAt("2029-12-20T10:30:00+02:00", split), 9);
  assert.equal(preferredAt("2029-12-20T11:30:00+02:00", split), 15); // 12:00 — מרחק שווה מ-09:00 ומ-15:00: המאוחרת
  assert.equal(preferredAt("2029-12-20T13:30:00+02:00", split), 15);
});

test("ברירת מחדל להיום: שעות שעברו אינן מוצעות", () => {
  // 11:30: נשארו 12:00 ו-13:00 בלבד; 09:00–11:00 עברו
  const minutes = defaultStartMinutes({ date: DATE, day: DAY, track: "BOYS", now: at("11:30") });
  assert.ok(minutes === 12 * 60 || minutes === 13 * 60, String(minutes));
});

test("ברירת מחדל בלי אף שעה אפשרית (שעות בטעינה, יום סגור, אורח): נשארת השעה המעוגלת, עד 23:00", () => {
  const closed: ResolvedDay = { source: "exception", closed: true, note: null, windows: [] };
  for (const day of [null, closed, { ...DAY, windows: [] }]) {
    assert.equal(preferredAt("2029-12-20T09:43:00+02:00", day), 10);
    assert.equal(preferredAt("2029-12-20T23:10:00+02:00", day), 23);
  }
});

// ───────────── משך של כמה שעות ─────────────
const MORNING = { date: DATE, day: DAY, track: "BOYS" as const, now: at("06:00") };

test("משכים: באתר 1–4 שעות שלמות, בניהול כל רבע שעה עד 4 שעות, ותפריט הטלפון הישן ללא שינוי", () => {
  assert.deepEqual(WEB_DURATION_OPTIONS.map((o) => o.minutes), [60, 120, 180, 240]);
  for (const bad of [0, 30, 90, 150, 300, NaN]) assert.equal(isWebDuration(bad), false, String(bad));
  assert.equal(ADMIN_DURATION_OPTIONS.length, 16);
  assert.ok(ADMIN_DURATION_OPTIONS.every((o, i) => o.minutes === (i + 1) * 15));
  assert.deepEqual(DURATION_OPTIONS.map((o) => o.minutes), [15, 30, 45, 60, 90, 120, 180]);
});

test("משכים אפשריים משעת התחלה: עד סגירה, ורק כשאותה קליניקה פנויה לכל המשך", () => {
  assert.deepEqual(availableDurations(MORNING, 9 * 60, null), [60, 120, 180, 240]);
  assert.deepEqual(availableDurations(MORNING, 12 * 60, null), [60, 120]); // סגירה ב-14:00
  // קליניקה א' פנויה עד 11:00 וקליניקה ב' מ-11:00: אין אחת פנויה ל-3 שעות מ-09:00
  const rooms = [[busy("11:00", "14:00")], [busy("09:00", "11:00")]];
  assert.deepEqual(availableDurations(MORNING, 9 * 60, rooms), [60, 120]);
  assert.deepEqual(availableDurations(MORNING, 9 * 60, [[busy("09:00", "10:00")]]), []);
});

test("חפיפה לפי המשך: הזמנה צמודה אינה חופפת", () => {
  const taken = [busy("11:00", "12:00")];
  assert.equal(overlapsBusy(DATE, 9 * 60, taken, 120), false);
  assert.equal(overlapsBusy(DATE, 9 * 60, taken, 180), true);
  assert.equal(overlapsBusy(DATE, 12 * 60, taken, 120), false);
});

test("משך ארוך בלי אף שעה: מפנים לקיצור המשך ולא לתאריך אחר", () => {
  const roomBusy = [busy("10:00", "11:00"), busy("12:00", "13:00")];
  const context = { ...MORNING, durationMinutes: 180 };
  assert.equal(hasBookableStart(context, roomBusy), false);
  assert.equal(
    timeBlockReason({ ...context, startMinutes: 9 * 60, roomBusy, otherRoomsBusy: [roomBusy] }),
    renderMessage("DURATION_UNAVAILABLE"),
  );
  assert.equal(
    timeBlockReason({ ...context, startMinutes: 9 * 60, roomBusy, otherRoomsBusy: [[]] }),
    null, // נשארת הודעת 'הקליניקה תפוסה' הקיימת
  );
});

test("תפוסת קליניקה מתוך תפוסת היום כוללת את החדר המשולב", () => {
  const entry = (key: "ROOM1" | "ROOM2" | "ROOM1_2" | "ROOM3") => ({ ...busy("09:00", "10:00"), room: { key } });
  const day = [entry("ROOM1_2"), entry("ROOM3")];
  assert.deepEqual(roomBusyOf(day, "ROOM1").map((b) => b.room.key), ["ROOM1_2"]);
  assert.deepEqual(roomBusyOf(day, "ROOM3").map((b) => b.room.key), ["ROOM3"]);
  assert.deepEqual(roomBusyOf([entry("ROOM2")], "ROOM1_2").map((b) => b.room.key), ["ROOM2"]);
});
