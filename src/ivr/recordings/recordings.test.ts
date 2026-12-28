import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FOLDERS, RECORDED_MESSAGES } from "./catalog";
import { renderText } from "./render";
import { LIST_URL, YemotRecordings, type Recordings } from "./store";
import { recordingsDocument } from "./document";
import { toMessages } from "../say";

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return e.name === "recordings" ? [] : sources(path);
    return /\.tsx?$/.test(e.name) && !e.name.includes(".test.") ? [readFileSync(path, "utf8")] : [];
  });

test("קטלוג: מזהים, נתיבים ונוסחים ייחודיים, ובתיקיית המערכת בלבד", () => {
  for (const key of ["id", "file", "text"] as const) {
    assert.equal(new Set(RECORDED_MESSAGES.map((m) => m[key])).size, RECORDED_MESSAGES.length, key);
  }
  for (const m of RECORDED_MESSAGES) assert.match(m.file, /^\/90\/\d+\/\d{3}$/);
  for (const f of FOLDERS) assert.equal(new Set(f.entries.map((e) => e[0])).size, f.entries.length, f.key);
});

test("קטלוג: כל נוסח קיים בקוד הקו מילה במילה", () => {
  const code = [...sources("src/ivr"), readFileSync("src/lib/booking-messages.ts", "utf8")].join("\n");
  assert.deepEqual(RECORDED_MESSAGES.filter((m) => !code.includes(m.text)).map((m) => m.id), []);
});

test("רשימת ההקלטות במסמך מעודכנת (לעדכון: UPDATE_DOCS=1)", () => {
  const path = "docs/IVR-RECORDINGS.md";
  if (process.env.UPDATE_DOCS) writeFileSync(path, recordingsDocument());
  assert.equal(readFileSync(path, "utf8").replace(/\r\n/g, "\n"), recordingsDocument());
});

const only = (...files: string[]): Recordings => ({ find: (f) => (files.includes(f) ? f : undefined), refreshIfStale() {} });
const shape = (text: string, r: Recordings) => renderText(text, r).map((m) => `${m.type}:${m.data}`);

test("בלי הקלטות התוצאה זהה להקראה הקודמת", () => {
  const text = "ברוכים הבאים לקפסולה, קליניקות מעוצבות להשכרה לפי שעה, לאישור 1";
  assert.deepEqual(renderText(text), toMessages(text));
  assert.deepEqual(renderText(text, only()), toMessages(text));
});

test("משפט קבוע מושמע מקובץ, והנתונים הדינמיים מוקראים סביבו", () => {
  assert.deepEqual(shape("ברוכים הבאים לקפסולה, קליניקות מעוצבות להשכרה לפי שעה", only("/90/2/001")), ["file:/90/2/001"]);
  assert.deepEqual(shape("קליניקה 2, יום שני, לשמיעה חוזרת 1, לחזרה כוכבית", only("/90/1/012", "/90/1/011")), [
    "text:קליניקה 2, יום שני",
    "file:/90/1/012",
    "file:/90/1/011",
  ]);
});

test("הרצף הארוך עדיף, ואין התאמה בתוך חלק של משפט", () => {
  const all = only(...RECORDED_MESSAGES.map((m) => m.file));
  assert.deepEqual(shape("לבאה 1, לקודמת 2, לביטול 3, לפרטים 4, להיסטוריה 5", all), ["file:/90/6/003"]);
  assert.deepEqual(shape("קיבלתם להתראות ממני", all), ["text:קיבלתם להתראות ממני"]);
  assert.deepEqual(shape("השעה שנבחרה מחוץ לשעות הפעילות. יש לבחור שעה אחרת.", all), ["file:/90/5/059"]);
});

test("רשימה מימות: נטענת ברקע, מתעדכנת אחרי 5 דקות, ותקלה שומרת את הידוע", async () => {
  let names = ["001.wav", "notes.txt"];
  let down = false;
  let requests = 0;
  let now = 1_000_000;
  const fetcher = (async (url: string, init: { body: URLSearchParams }) => {
    assert.equal(url, LIST_URL);
    requests++;
    if (down) throw new Error("network");
    const ok = init.body.get("path") === "ivr2:/90/2";
    return { json: async () => (ok ? { responseStatus: "OK", files: names.map((name) => ({ name })) } : { responseStatus: "ERROR" }) };
  }) as unknown as typeof fetch;
  const store = new YemotRecordings("key", fetcher, () => now);

  store.refreshIfStale();
  assert.equal(store.find("/90/2/001"), undefined, "שיחה לא ממתינה לטעינה");
  await store.refresh();
  assert.equal(store.find("/90/2/001"), "/90/2/001");
  assert.equal(requests, FOLDERS.length);

  store.refreshIfStale();
  assert.equal(requests, FOLDERS.length, "בתוך 5 דקות אין פנייה נוספת");

  now += 5 * 60_000;
  down = true;
  await store.refresh();
  assert.equal(store.find("/90/2/001"), "/90/2/001");

  down = false;
  names = [];
  await store.refresh();
  assert.equal(store.find("/90/2/001"), undefined);
});

/** רשימה של תיקייה 90/2 בלבד, כמו שימות מחזירה */
async function loaded(files: object[]) {
  const fetcher = (async (_url: string, init: { body: URLSearchParams }) => ({
    status: 200,
    json: async () => (init.body.get("path") === "ivr2:/90/2" ? { responseStatus: "OK", files } : { responseStatus: "ERROR" }),
  })) as unknown as typeof fetch;
  const store = new YemotRecordings("key", fetcher);
  await store.refresh();
  return store;
}

test("קבצים שימות מספרה מחדש מזוהים לפי הכותרת, ולא לפי שם הקובץ", async () => {
  const store = await loaded([
    { name: "000.wav", meta: { title: "001.wav" } },
    { name: "001.wav", meta: { title: "003.wav" } },
    { name: "002.wav", meta: { title: "ברכה חדשה" } },
  ]);
  assert.equal(store.find("/90/2/001"), "/90/2/000");
  assert.equal(store.find("/90/2/003"), "/90/2/001");
  assert.equal(store.find("/90/2/000"), undefined);
  assert.equal(store.find("/90/2/002"), undefined, "כותרת לא מזוהה: לא משמיעים לפי שם הקובץ");
  assert.deepEqual(renderText("ברוכים הבאים לקפסולה, קליניקות מעוצבות להשכרה לפי שעה", store), [{ type: "file", data: "/90/2/000" }]);
});

test("כמה קבצים לאותה הודעה: בעל הכותרת קודם, ומביניהם החדש ביותר", async () => {
  const store = await loaded([
    { name: "001.wav" },
    { name: "004.wav", mtime: "18/12/2026 10:00", meta: { title: "001.wav" } },
    { name: "005.wav", mtime: "17/12/2026 10:00", meta: { title: "001" } },
  ]);
  assert.equal(store.find("/90/2/001"), "/90/2/004");
});

test("טעינה מוצלחת נרשמת עם מספר ההודעות שזוהו והתיקיות שנכשלו", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  await loaded([{ name: "000.wav", meta: { title: "001.wav" } }, { name: "009.wav", meta: { title: "999.wav" } }]);
  const line = String(log.mock.calls[0].arguments[0]);
  assert.match(line, new RegExp(`loaded: identified=1/${RECORDED_MESSAGES.length} folders=1/${FOLDERS.length} failed: 1 \\(http 200, ERROR: \\)`));
});

test("כשכל התיקיות נדחות נרשמת הסיבה, בלי המפתח", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const fetcher = (async () => ({ status: 200, json: async () => ({ responseStatus: "FORBIDDEN", message: "token secret-key blocked" }) })) as unknown as typeof fetch;
  await new YemotRecordings("secret-key", fetcher).refresh();
  const line = String(warn.mock.calls[0].arguments[0]);
  assert.match(line, /FORBIDDEN: token \*\*\* blocked/);
  assert.ok(!line.includes("secret-key"), line);
});

test("תקלת רשת רגעית בתיקייה: ניסיון נוסף באותה טעינה, ותקלה מתמשכת נרשמת", async (t) => {
  const log = t.mock.method(console, "log", () => {});
  const calls = new Map<string, number>();
  const fetcher = (async (_url: string, init: { body: URLSearchParams }) => {
    const path = init.body.get("path")!;
    const n = (calls.get(path) ?? 0) + 1;
    calls.set(path, n);
    if (path.endsWith("/10") && n === 1) throw new TypeError("fetch failed");
    if (path.endsWith("/9")) throw new TypeError("fetch failed");
    return { status: 200, json: async () => ({ responseStatus: "OK", files: [] }) };
  }) as unknown as typeof fetch;
  await new YemotRecordings("key", fetcher).refresh();
  const line = String(log.mock.calls[0]!.arguments[0]);
  assert.doesNotMatch(line, /10 \(TypeError\)/);
  assert.match(line, /9 \(TypeError\)/);
  assert.equal(calls.size, 10);
  assert.deepEqual([...calls].filter(([, n]) => n > 1).map(([path, n]) => [path.split("/").at(-1), n]).sort(), [["10", 2], ["9", 3]]);
});
