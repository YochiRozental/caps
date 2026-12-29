import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Zmanim } from "@hebcal/core/dist/esm/index";
import { NextRequest } from "next/server";
import { createAppointment, createBookingHold } from "@/lib/booking";
import { startTimeReason } from "@/lib/booking-availability";
import { renderMessage } from "@/lib/booking-messages";
import { jerusalemWallInstant } from "@/lib/jerusalem-time";
import { jerusalemParts, resolveDay, dayForTrack, type HoursWindow } from "@/lib/opening-hours";
import { closureGate, TEST_CLOSURE_COOKIE } from "@/lib/shabbat/gate";
import { bookingRejection, dayLimit, resolveBookingDay, shabbatViolation } from "@/lib/shabbat/rules";
import { greetingFor } from "@/lib/shabbat/screen";
import { closureAt, closureOfDate, currentClosure, isHolyDate, nextClosure } from "@/lib/shabbat/times";

const clock = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
const at = (date: string, time: string) => {
  const [h, m] = time.split(":").map(Number);
  return jerusalemWallInstant(date, h * 60 + m);
};
const violation = (date: string, from: string, to: string) => shabbatViolation(at(date, from), at(date, to))?.code ?? null;
const second = (d: Date, delta: number) => new Date(d.getTime() + delta * 1000);

// ───────────────────────────── זמנים ─────────────────────────────

test("כניסה 40 דקות לפני השקיעה ויציאה 72 דקות אחריה: חורף, קיץ ואחרי מעברי שעון", () => {
  // שבוע לפני ואחרי מעבר לשעון קיץ (26.3.2027) ולשעון חורף (31.10.2027)
  for (const [date, entry, exit] of [
    ["2027-01-02", "16:06", "18:03"],
    ["2027-03-27", "18:15", "20:11"],
    ["2027-04-03", "18:19", "20:16"],
    ["2027-07-10", "19:08", "21:04"],
    ["2027-10-30", "17:13", "19:07"],
    ["2027-11-06", "16:07", "18:02"],
  ]) {
    const c = closureOfDate(date);
    assert.equal(c.kind, "SHABBAT", date);
    assert.equal(clock(c.start), entry, `${date} entry`);
    assert.equal(clock(c.end), exit, `${date} exit`);
  }
});

test("גבולות: שנייה לפני הכניסה פתוח, ברגע הכניסה סגור; שנייה לפני היציאה סגור, ברגע היציאה פתוח", () => {
  for (const date of ["2027-01-02", "2027-07-10", "2027-10-11"]) {
    const c = closureOfDate(date);
    assert.equal(closureAt(second(c.start, -1)), null, `${date} before entry`);
    assert.ok(closureAt(c.start), `${date} at entry`);
    assert.ok(closureAt(second(c.start, 1)), `${date} after entry`);
    assert.ok(closureAt(second(c.end, -1)), `${date} before exit`);
    assert.equal(closureAt(c.end), null, `${date} at exit`);
    assert.equal(closureAt(second(c.end, 1)), null, `${date} after exit`);
  }
});

test("חגי ארץ ישראל בלבד: אין יום טוב שני של גלויות, ואין סגירה בחול המועד או בפורים", () => {
  for (const d of ["2027-04-22", "2027-04-28", "2027-06-11", "2027-10-02", "2027-10-03", "2027-10-11"]) assert.ok(isHolyDate(d), d);
  // 23.4 ו-29.4 = יום טוב שני בגלויות (חמישי/חמישי); 25.4 חול המועד; 23.3 פורים
  for (const d of ["2027-04-25", "2027-04-29", "2027-10-18", "2027-03-23", "2027-05-12"]) assert.equal(isHolyDate(d), false, d);
});

test("חג צמוד לשבת ורצף ימים טובים: סגירה אחת בלי פתיחה באמצע", () => {
  // שבועות ביום שישי + שבת
  const shavuot = closureOfDate("2027-06-11");
  assert.equal(shavuot, closureOfDate("2027-06-12"));
  assert.deepEqual([shavuot.firstDate, shavuot.lastDate, shavuot.kind], ["2027-06-11", "2027-06-12", "SHABBAT_CHAG"]);
  // ראש השנה בשבת וראשון
  const rosh = closureOfDate("2027-10-03");
  assert.deepEqual([rosh.firstDate, rosh.lastDate], ["2027-10-02", "2027-10-03"]);
  for (const c of [shavuot, rosh])
    for (let t = c.start.getTime(); t < c.end.getTime(); t += 15 * 60_000) assert.ok(closureAt(new Date(t)), new Date(t).toISOString());
  assert.equal(nextClosure(second(rosh.start, -1)).firstDate, "2027-10-02");
});

test("נוסח מסך הסגירה מותאם לשבת, לחג ולרצף", () => {
  assert.equal(greetingFor(closureOfDate("2027-01-02")).title, "שבת שלום");
  assert.equal(greetingFor(closureOfDate("2027-04-22")).title, "חג שמח");
  assert.equal(greetingFor(closureOfDate("2027-10-11")).title, "גמר חתימה טובה");
  assert.equal(greetingFor(closureOfDate("2027-10-02")).title, "שבת שלום ושנה טובה");
  assert.equal(greetingFor(closureOfDate("2027-06-11")).title, "שבת שלום וחג שמח");
});

// ───────────────────────────── הזמנות ─────────────────────────────

test("ערב שבת וערב חג: מותר להסתיים בדיוק ב-12:00, אסור אחרי", () => {
  for (const date of ["2027-01-01" /* שישי */, "2027-04-21" /* ערב פסח, רביעי */, "2027-06-10" /* ערב שבועות */]) {
    assert.equal(violation(date, "11:00", "12:00"), null, date);
    assert.equal(violation(date, "08:00", "12:00"), null, date);
    assert.equal(violation(date, "11:00", "12:05"), "EREV_EARLY_END", date);
    assert.equal(violation(date, "12:00", "13:00"), "EREV_EARLY_END", date);
  }
  assert.equal(violation("2027-01-03", "13:00", "14:00"), null);
});

test("שבת ויום טוב חסומים כל היום, וגם בליל הכניסה", () => {
  assert.equal(violation("2027-01-02", "10:00", "11:00"), "SHABBAT_CLOSED");
  assert.equal(violation("2027-04-22", "10:00", "11:00"), "CHAG_CLOSED");
  assert.equal(violation("2027-01-01", "16:30", "17:30"), "SHABBAT_CLOSED");
  // באמצע רצף (ליל שבת שאחרי שבועות)
  assert.equal(violation("2027-06-11", "22:00", "23:00"), "SHABBAT_CLOSED");
});

test("מוצאי שבת וחג: מהשעה העגולה הראשונה שאחרי היציאה", () => {
  // יציאה 18:03 -> 19:00
  assert.equal(violation("2027-01-02", "18:00", "19:00"), "SHABBAT_CLOSED");
  assert.equal(violation("2027-01-02", "18:30", "19:30"), "MOTZAEI_NOT_YET");
  assert.equal(violation("2027-01-02", "19:00", "20:00"), null);
  // קיץ: יציאה 21:04 -> 22:00
  assert.equal(violation("2027-07-10", "21:00", "22:00"), "SHABBAT_CLOSED");
  assert.equal(violation("2027-07-10", "21:30", "22:30"), "MOTZAEI_NOT_YET");
  assert.equal(violation("2027-07-10", "22:00", "23:00"), null);
  // מוצאי חג ביום חול (יציאה 20:29)
  assert.equal(violation("2027-04-22", "21:00", "22:00"), null);
});

const weekly = (weekday: number, s: number, e: number, activity: "BOYS" | "GIRLS" = "BOYS"): HoursWindow => ({ weekday, date: null, startMinutes: s * 60, endMinutes: e * 60, closed: false, activity });
const windows = (date: string, list: HoursWindow[] = []) => resolveBookingDay(list, date).windows.map((w) => [w.startMinutes / 60, w.endMinutes / 60]);

test("שעות היום: ערב חג נחתך ב-12:00, חג סגור, ומוצאי שבת נפתח אוטומטית מהשעה העגולה שאחרי היציאה", () => {
  assert.deepEqual(windows("2027-04-21"), [[7, 12]]);
  assert.equal(resolveBookingDay([], "2027-04-22").windows[0]?.startMinutes, 21 * 60);
  assert.equal(resolveBookingDay([], "2027-06-11").closed, true);
  // מוצאי שבת: בלי שום הגדרה, חורף וקיץ; חלון של מנהל מצמצם
  assert.deepEqual(windows("2027-01-02"), [[19, 24]]);
  assert.deepEqual(windows("2027-07-10"), [[22, 24]]);
  assert.deepEqual(windows("2027-01-02", [weekly(6, 18, 24)]), [[19, 24]]);
  assert.deepEqual(windows("2027-07-10", [weekly(6, 18, 24)]), [[22, 24]]);
  assert.deepEqual(windows("2027-07-10", [weekly(6, 18, 22)]), []);
  assert.deepEqual(windows("2027-01-03", [weekly(0, 9, 17)]), [[9, 17]]);
  assert.equal(dayLimit("2027-01-03"), null);
  // חריג של מנהל לא עוקף את המגבלה
  const exception: HoursWindow = { weekday: null, date: "2027-04-21", startMinutes: 8 * 60, endMinutes: 20 * 60, closed: false, activity: "BOYS" };
  assert.deepEqual(windows("2027-04-21", [exception]), [[8, 12]]);
});

test("מסך ההזמנה מסביר למה שעה חסומה", () => {
  const reason = (date: string, hour: number, list: HoursWindow[] = []) =>
    startTimeReason({ date, day: resolveBookingDay(list, date), track: "BOYS", now: new Date("2026-12-01T00:00:00Z") }, hour * 60);
  assert.equal(reason("2027-01-01", 11), null);
  assert.equal(reason("2027-01-01", 12), renderMessage("EREV_EARLY_END"));
  assert.equal(reason("2027-04-22", 21, [weekly(4, 7, 24)]), null);
  assert.equal(reason("2027-04-22", 20, [weekly(4, 7, 24)]), renderMessage("MOTZAEI_NOT_YET", "client", { from: "21:00" }));
  assert.equal(reason("2027-06-11", 10), renderMessage("CHAG_CLOSED"));
  assert.equal(reason("2027-01-02", 10), renderMessage("MOTZAEI_NOT_YET", "client", { from: "19:00" }));
  assert.equal(reason("2027-01-02", 19), null);
  assert.equal(resolveDay([], "2027-01-01").windows[0].endMinutes, 12 * 60);
});

test("יצירת הזמנה והחזקה נדחות בשרת לכל מקור, כולל מנהל, עוד לפני גישה למסד", async () => {
  // שבוע עתידי: ערב שבת אחרי 12:00
  let date = new Date(Date.now() + 40 * 86_400_000);
  while (jerusalemParts(date).weekday !== 5) date = new Date(date.getTime() + 86_400_000);
  const startTime = at(jerusalemParts(date).date, "13:00");
  const endTime = at(jerusalemParts(date).date, "14:00");
  for (const source of ["WEB", "IVR", "ADMIN", "SHIFT"] as const)
    for (const create of [createAppointment, createBookingHold])
      await assert.rejects(create({ userId: "x", roomKey: "ROOM1", startTime, endTime, source }), /עד השעה 12:00|ביום טוב|בשבת/);
});

// ───────────────────────────── משמרות ─────────────────────────────

test("משמרת קבועה: חג וערב חג נדחים בלי להיספר; שישי אחרי 12:00 נדחה כהתנגשות", async () => {
  let shiftWindow = { startMinutes: 15 * 60, endMinutes: 19 * 60 };
  mock.module("@/lib/opening-hours-db", { namedExports: { loadWindows: async () => [], trackForUser: async () => "BOYS" } });
  mock.module("@/lib/rooms-db", { namedExports: { ensureRooms: async () => {} } });
  mock.module("@/lib/shifts/windows-db", { namedExports: { requireActiveWindow: async () => ({ id: "w", ...shiftWindow, monthlyPriceAgorot: 100, workshopMonthlyPriceAgorot: 100, active: true }) } });
  const { planOccurrences } = await import("@/lib/shifts/schedule");
  const db = { room: { findUnique: async () => ({ id: "r", active: true }) } } as never;
  const plan = (weekday: number, from: string, to: string) => planOccurrences({ userId: "u", roomKey: "ROOM1", weekday, windowId: "w", from, to, startDate: from }, db);

  // ימי חמישי: 22.4 חג (פסח), 10.6 ערב שבועות
  const thursdays = await plan(4, "2027-04-15", "2027-06-17");
  const skipped = thursdays.occurrences.filter((o) => o.skipReason).map((o) => [o.date, o.skipReason]);
  assert.deepEqual(skipped, [["2027-04-22", "חג"], ["2027-06-10", "ערב חג"]]);

  // שישי אחר הצהריים: אי אפשר
  const fridays = await plan(5, "2027-01-08", "2027-01-15");
  assert.equal(fridays.conflicts.length, 2);
  assert.ok(fridays.occurrences.every((o) => !o.skipReason));

  // שישי בבוקר מותר; שישי שהוא יום טוב (שבועות) נדחה
  shiftWindow = { startMinutes: 7 * 60, endMinutes: 11 * 60 };
  const mornings = await plan(5, "2027-06-04", "2027-06-18");
  assert.equal(mornings.conflicts.length, 0);
  assert.deepEqual(mornings.occurrences.filter((o) => o.skipReason).map((o) => o.date), ["2027-06-11"]);
});

// ───────────────────────────── סגירת האתר ─────────────────────────────

const request = (pathname: string, init: { headers?: Record<string, string>; method?: string; host?: string } = {}) =>
  new NextRequest(`https://${init.host ?? "caps.co.il"}${pathname}`, { method: init.method, headers: init.headers });
const DURING = closureOfDate("2027-01-02").start;
const BEFORE = second(DURING, -1);

test("בזמן הסגירה כל עמוד וכל API חסומים (כולל מנהל ומחובר); לפני הכניסה ואחרי היציאה פתוח", async () => {
  const adminCookie = { headers: { cookie: "__Secure-authjs.session-token=x" } };
  for (const p of ["/", "/booking", "/booking/my", "/admin", "/admin/appointments", "/login", "/register", "/payments/return", "/staging-login"]) {
    const res = closureGate(request(p, adminCookie), DURING);
    assert.equal(res?.status, 503, p);
    assert.ok(Number(res!.headers.get("Retry-After")) > 0);
    assert.match(await res!.text(), /שבת שלום[\s\S]*האתר סגור במהלך השבת\.[\s\S]*נשוב לפעילות במוצאי שבת\./);
    assert.equal(closureGate(request(p), BEFORE), null, p);
    assert.equal(closureGate(request(p), closureOfDate("2027-01-02").end), null, p);
  }
  for (const [p, method] of [["/api/appointments", "POST"], ["/api/admin/payments/holds", "POST"], ["/api/payments/holds", "POST"], ["/api/auth/session", "GET"], ["/api/cron/other", "POST"], ["/api/payments/webhook", "POST"], ["/brand/../api/appointments", "POST"]]) {
    const res = closureGate(request(p, { method }), DURING);
    assert.equal(res?.status, 503, p);
    assert.equal((await res!.json()).code, "SITE_CLOSED");
  }
});

test("התראות תשלום, קרונים, robots/sitemap ונכסים ציבוריים נשארים פתוחים", () => {
  for (const p of ["/api/payments/webhook/make-grow", "/api/payments/webhook/grow", "/api/cron/payment-recovery", "/api/cron/shift-billing", "/robots.txt", "/sitemap.xml", "/brand/logo-full.png", "/icon.png"])
    assert.equal(closureGate(request(p), DURING), null, p);
});

test("מצב הסגירה נגיש לדפדפן, כולל הזמן עד לשינוי", async () => {
  const open = await closureGate(request("/api/closure-status"), BEFORE)!.json();
  assert.deepEqual(open, { closed: false, changesInMs: 1000 });
  const closed = await closureGate(request("/api/closure-status"), DURING)!.json();
  assert.equal(closed.closed, true);
});

test("עוגיית הבדיקה סוגרת רק בסביבה שאינה Production, ולעולם אינה פותחת", () => {
  const cookie = { headers: { cookie: `${TEST_CLOSURE_COOKIE}=${BEFORE.getTime() + 60_000}` } };
  const saved = process.env.RENDER_EXTERNAL_HOSTNAME;
  try {
    process.env.RENDER_EXTERNAL_HOSTNAME = "hakapsula.onrender.com";
    assert.equal(closureGate(request("/", cookie), BEFORE), null);
    process.env.RENDER_EXTERNAL_HOSTNAME = "caps-staging-ppb1.onrender.com";
    assert.equal(closureGate(request("/", cookie), BEFORE)?.status, 503);
    assert.equal(closureGate(request("/", { headers: { cookie: `${TEST_CLOSURE_COOKIE}=1` } }), DURING)?.status, 503);
  } finally {
    if (saved === undefined) delete process.env.RENDER_EXTERNAL_HOSTNAME;
    else process.env.RENDER_EXTERNAL_HOSTNAME = saved;
  }
});

test("כשל בחישוב הזמנים: ההזמנות נדחות, היום סגור והאתר נשאר סגור", async () => {
  const broken = mock.method(Zmanim.prototype, "sunset", () => new Date(NaN));
  try {
    // תאריכים שעוד לא חושבו (לא במטמון), שבת ויום רגיל שלפניה
    assert.equal(violation("2031-03-08", "10:00", "11:00"), "CLOSURE_UNKNOWN");
    assert.equal(violation("2031-03-07", "09:00", "10:00"), "CLOSURE_UNKNOWN");
    assert.equal(resolveBookingDay([], "2031-03-07").closed, true);
    const now = at("2031-03-15", "10:00");
    assert.deepEqual(currentClosure(now), { closed: true, closure: null });
    assert.equal(closureGate(request("/booking"), now)?.status, 503);
  } finally {
    broken.mock.restore();
  }
});

// ───────────────────────────── רישיון ─────────────────────────────

test("@hebcal (GPL) לא מגיע לקוד הדפדפן: אף רכיב use client אינו תלוי בו, גם בעקיפין", () => {
  const src = path.resolve(__dirname, "../..");
  const files = (readdirSync(src, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f) && !f.startsWith("generated")).map((f) => path.join(src, f));
  const resolve = (spec: string, from: string) => {
    const base = spec.startsWith("@/") ? path.join(src, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
    return base && files.find((f) => f === `${base}.ts` || f === `${base}.tsx` || f === path.join(base, "index.ts"));
  };
  const seen = new Set<string>();
  const queue = files.filter((f) => /^\s*["']use client["']/.test(readFileSync(f, "utf8")));
  assert.ok(queue.length > 10);
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(file, "utf8").replace(/^import type [\s\S]*?;$/gm, "");
    assert.doesNotMatch(code, /@hebcal\//, `${path.relative(src, file)} מגיע לדפדפן ומייבא @hebcal`);
    for (const m of code.matchAll(/(?:from\s+|import\()\s*["']([^"']+)["']/g)) {
      const next = resolve(m[1], file);
      if (next) queue.push(next);
    }
  }
});

test("בלי שעות שמותרות למשתמש בתאריך, ההודעה על כך קודמת להודעות ערב ומוצאי שבת וחג", () => {
  const none = renderMessage("NO_ACTIVITY_DAY");
  const window = (weekday: number, s: number, e: number, activity: "BOYS" | "GIRLS"): HoursWindow => ({ weekday, date: null, startMinutes: s * 60, endMinutes: e * 60, closed: false, activity });
  const reason = (date: string, hour: number, list: HoursWindow[] = []) =>
    startTimeReason({ date, day: dayForTrack(resolveBookingDay(list, date), "GIRLS"), track: "GIRLS", now: new Date("2026-12-01T00:00:00Z") }, hour * 60);
  // ערב שבת וערב חג במסלול בנים בלבד: לא מציעים לבחור שעה מוקדמת יותר
  for (const hour of [10, 13, 19]) assert.equal(reason("2027-01-01", hour), none);
  assert.equal(reason("2027-04-21", 13, [window(3, 7, 24, "BOYS")]), none);
  // יש למשתמשת שעות רק אחרי 12:00 בערב שבת: אחרי החיתוך לא נשארה אף שעה
  assert.equal(reason("2027-01-01", 13, [window(5, 12, 16, "GIRLS")]), none);
  // יש לה שעות: הודעת ערב שבת נשמרת
  assert.equal(reason("2027-01-01", 13, [window(5, 7, 16, "GIRLS")]), renderMessage("EREV_EARLY_END"));
  // מוצאי שבת: בלי שעות למסלול — אין פעילות; עם שעות — מאיזו שעה
  assert.equal(reason("2027-01-02", 10, [window(6, 7, 24, "BOYS")]), none);
  assert.equal(reason("2027-01-02", 10), renderMessage("MOTZAEI_NOT_YET", "client", { from: "19:00" }));
  // יום רגיל: בלי שעות למסלול, ומחוץ לשעות
  assert.equal(reason("2027-01-04", 10, [window(1, 7, 24, "BOYS")]), none);
  assert.equal(reason("2027-01-04", 20, [window(1, 9, 17, "GIRLS")]), renderMessage("OUTSIDE_HOURS"));
  // שבת וחג עצמם: הודעת הסגירה קודמת
  assert.equal(reason("2027-06-11", 10), renderMessage("CHAG_CLOSED"));
});

test("בשרת אותו סדר הודעות כמו במסך, בלי לשנות מה נדחה", () => {
  const boysOnly = [0, 1, 2, 3, 4, 5, 6].map((d) => weekly(d, 7, 24, "BOYS"));
  const code = (date: string, from: string, to: string, source = "WEB", track: "BOYS" | "GIRLS" | "FAMILIES" = "GIRLS", windows = boysOnly) =>
    bookingRejection(windows, at(date, from), at(date, to), source, track)?.code ?? null;

  // המקרה שדווח: לקוחה, שישי 1.1.2027, 19:00–20:00
  assert.equal(code("2027-01-01", "19:00", "20:00"), "NO_ACTIVITY_DAY");
  // ערב שבת וחג, מוצאי שבת וחג ויום רגיל — בלי שעות למשתמשת
  for (const date of ["2027-01-01", "2027-04-21", "2027-01-02", "2027-04-22", "2027-01-04"]) {
    assert.equal(code(date, "13:00", "14:00"), "NO_ACTIVITY_DAY", date);
    assert.equal(code(date, "13:00", "14:00", "IVR"), "NO_ACTIVITY_DAY", date);
  }
  // יש שעות בתאריך: ההודעות הקיימות נשארות
  assert.equal(code("2027-01-01", "13:00", "14:00", "WEB", "BOYS"), "EREV_EARLY_END");
  assert.equal(code("2027-01-01", "19:00", "20:00", "WEB", "BOYS"), "SHABBAT_CLOSED");
  assert.equal(code("2027-01-02", "18:30", "19:30", "WEB", "BOYS"), "MOTZAEI_NOT_YET");
  assert.equal(code("2027-01-04", "13:00", "14:00", "WEB", "BOYS"), null);
  // שבת עצמה ויום סגור קודמים; מנהל וחשבון בלי מגדר ללא שינוי בסיבה
  // יום שסגור כולו (שבועות שאחריו שבת)
  assert.equal(code("2027-06-11", "10:00", "11:00"), shabbatViolation(at("2027-06-11", "10:00"), at("2027-06-11", "11:00"))!.code);
  assert.equal(code("2027-01-01", "13:00", "14:00", "ADMIN"), "EREV_EARLY_END");
  assert.equal(code("2027-01-01", "13:00", "14:00", "WEB", "FAMILIES"), "ACCOUNT_SETUP_PENDING");
  // שעות שנחתכו כולן על ידי ערב שבת נחשבות כאין שעות
  assert.equal(code("2027-01-01", "13:00", "14:00", "WEB", "GIRLS", [weekly(5, 13, 18, "GIRLS")]), "NO_ACTIVITY_DAY");
});
