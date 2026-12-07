import { test } from "node:test";
import assert from "node:assert/strict";
import { pickBestClinic, rankClinic, isClinicFree, type BlockingBooking } from "@/lib/auto-clinic-rank";
import type { RoomKey } from "@/generated/prisma/client";

const t = (h: number, m = 0) => new Date(Date.UTC(2030, 5, 10, h, m));
const b = (roomKey: RoomKey, s: number, e: number): BlockingBooking => ({ roomKey, startTime: t(s), endTime: t(e) });
const pick = (all: BlockingBooking[], s = 10, e = 11) => pickBestClinic(all, all, t(s), t(e))?.roomKey ?? null;

test("יום ללא הזמנות: קליניקה 1", () => {
  assert.equal(pick([]), "ROOM1");
});

test("קליניקה אחת פנויה בלבד", () => {
  const all = [b("ROOM1", 9, 12), b("ROOM2", 10, 11), b("ROOM4", 10, 12)];
  assert.equal(pick(all), "ROOM3");
});

test("אין קליניקה פנויה", () => {
  const all = [b("ROOM1", 10, 11), b("ROOM2", 10, 11), b("ROOM3", 9, 12), b("ROOM4", 10, 11)];
  assert.equal(pick(all), null);
});

test("הזמנה שחופפת חלקית לטווח חוסמת", () => {
  const part = (roomKey: RoomKey, sh: number, sm: number, eh: number, em: number): BlockingBooking => ({
    roomKey,
    startTime: t(sh, sm),
    endTime: t(eh, em),
  });
  const all = [part("ROOM1", 9, 30, 10, 30), part("ROOM2", 10, 30, 11, 30), part("ROOM3", 9, 0, 12, 0), part("ROOM4", 10, 15, 10, 45)];
  assert.equal(pick(all), null);
});

test("עדיפות 1: משתלבת בדיוק בין שתי הזמנות גוברת על צמידות לצד אחד", () => {
  const all = [b("ROOM1", 9, 10), b("ROOM2", 9, 10), b("ROOM3", 9, 10), b("ROOM3", 11, 12)];
  assert.equal(pick(all), "ROOM3");
});

test("עדיפות 2: צמודה לפני או אחרי, גם אם בקליניקה עם מספר גבוה יותר", () => {
  const all = [b("ROOM1", 6, 7), b("ROOM2", 6, 8), b("ROOM4", 11, 12)];
  assert.equal(pick(all), "ROOM4");
});

test("עדיפות 3: הפער הקטן ביותר", () => {
  const all = [b("ROOM1", 7, 8), b("ROOM2", 8, 9), b("ROOM3", 12, 13)];
  // ROOM1 gap 2h, ROOM2 gap 1h, ROOM3 gap 1h (אחרי). ROOM2 ו-ROOM3 שווים בפער; ל-ROOM2 אותה כמות שעות => לפי מספר
  assert.equal(pick(all), "ROOM2");
  // כשלקליניקה 3 פער של 0 (צמודה) היא גוברת
  assert.equal(pick([b("ROOM1", 7, 8), b("ROOM2", 8, 9), b("ROOM3", 11, 12)]), "ROOM3");
});

test("קליניקה עם הזמנות באותו יום עדיפה על קליניקה ריקה", () => {
  const all = [b("ROOM3", 15, 16)];
  assert.equal(pick(all), "ROOM3");
});

test("שוויון בפער: יותר שעות מוזמנות באותו יום", () => {
  const all = [b("ROOM1", 7, 8), b("ROOM2", 7, 8), b("ROOM2", 8, 9), b("ROOM3", 7, 8)];
  // לשלושתן פער של 2 שעות; ל-ROOM2 הכי הרבה שעות מוזמנות
  assert.equal(pick(all), "ROOM2");
});

test("שוויון מוחלט: סדר מספרי", () => {
  assert.equal(pick([b("ROOM2", 7, 8), b("ROOM3", 7, 8), b("ROOM4", 7, 8)]), "ROOM2");
});

test("חדר משולב חוסם קליניקות 1 ו-2 ונחשב הזמנה שלהן", () => {
  const combo = [b("ROOM1_2", 10, 11)];
  assert.equal(isClinicFree("ROOM1", combo, t(10), t(11)), false);
  assert.equal(isClinicFree("ROOM2", combo, t(10), t(11)), false);
  assert.equal(pick(combo), "ROOM3");
  // הזמנת משולב צמודה נחשבת שכנה של קליניקה 1
  assert.equal(rankClinic("ROOM1", combo, t(11), t(12)).tier, 2);
});

test("חדר הסדנאות אינו חוסם קליניקות 1–4 ואינו מוצע", () => {
  assert.equal(isClinicFree("ROOM1", [b("WORKSHOP", 10, 11)], t(10), t(11)), true);
  assert.equal(pick([]), "ROOM1");
});

test("הזמנה צמודה בקצה הטווח אינה חוסמת (סיום = התחלה)", () => {
  assert.equal(isClinicFree("ROOM1", [b("ROOM1", 9, 10), b("ROOM1", 11, 12)], t(10), t(11)), true);
});

test("בלי הזמנות באותו יום: שכבה 4 ופער אינסופי", () => {
  const rank = rankClinic("ROOM1", [], t(10), t(11));
  assert.equal(rank.tier, 4);
  assert.equal(rank.minGapMinutes, Infinity);
});
