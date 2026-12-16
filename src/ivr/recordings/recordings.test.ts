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

const only = (...files: string[]): Recordings => ({ has: (f) => files.includes(f), refreshIfStale() {} });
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
  assert.equal(store.has("/90/2/001"), false, "שיחה לא ממתינה לטעינה");
  await store.refresh();
  assert.equal(store.has("/90/2/001"), true);
  assert.equal(requests, FOLDERS.length);

  store.refreshIfStale();
  assert.equal(requests, FOLDERS.length, "בתוך 5 דקות אין פנייה נוספת");

  now += 5 * 60_000;
  down = true;
  await store.refresh();
  assert.equal(store.has("/90/2/001"), true);

  down = false;
  names = [];
  await store.refresh();
  assert.equal(store.has("/90/2/001"), false);
});
