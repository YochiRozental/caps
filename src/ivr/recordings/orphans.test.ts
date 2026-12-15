import { test } from "node:test";
import assert from "node:assert/strict";
import { orphanRecordings, parseYemotTime } from "./orphans";

const NOW = new Date("2026-12-15T12:00:00Z");
const DAY = 24 * 3_600_000;

test("הקלטת שם ללא פנייה במסד נחשבת שנותרה, ורק אחרי שחלף הזמן", () => {
  const files = [
    { name: "nameLAAAA1111.wav", mtime: "14/12/2026 13:49" },
    { name: "nameLBBBB2222.wav", mtime: "14/12/2026 13:49" },
    { name: "nameLCCCC3333.wav", mtime: "15/12/2026 13:30" },
    { name: "name-LDDDD4444.wav", mtime: "13/12/2026 10:00" },
    { name: "inquiryX.wav", mtime: "10/12/2026 10:00" },
  ];
  const referenced = new Set(["/99/inquiries/nameLBBBB2222.wav"]);
  assert.deepEqual(
    orphanRecordings(files, referenced, "/99/inquiries", NOW, DAY).map((f) => f.name),
    ["nameLAAAA1111.wav"],
  );
});

test("פורמט הזמן של ימות", () => {
  assert.equal(parseYemotTime("14/12/2026 13:49")?.toISOString(), "2026-12-14T10:49:00.000Z");
  assert.equal(parseYemotTime("בלי תאריך"), null);
});
