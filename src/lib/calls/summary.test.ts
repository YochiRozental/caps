import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeCall, cleanData, type EventType, type EventData } from "@/lib/calls/summary";
import { csvCell, parseCallFilters } from "@/lib/calls/query";

const at = (sec: number) => new Date(Date.UTC(2026, 11, 28, 10, 0, sec));
const ev = (type: EventType, sec: number, data?: EventData) => ({ type, occurredAt: at(sec), data });
const start = ev("CALL_START", 0);

test("מענה אוטומטי בלבד, ממקור שמכסה את כל המסלול: לא שיחה שלא נענתה", () => {
  const s = summarizeCall([start, ev("HANGUP", 40, { complete: true })]);
  assert.equal(s.outcome, "SELF_SERVICE");
  assert.equal(s.handling, "NONE");
  assert.equal(s.durationSec, 40);
});

test("ניתוק ממקור חלקי: התוצאה לא ידועה ולא מוסקת", () => {
  assert.equal(summarizeCall([start, ev("HANGUP", 40)]).outcome, "UNKNOWN");
});

test("בלי ניתוק: שיחה פעילה, ובלי משך", () => {
  const s = summarizeCall([start]);
  assert.equal(s.outcome, "ACTIVE");
  assert.equal(s.durationSec, null);
});

test("ניתוק בזמן המתנה: ממתינה לטיפול", () => {
  const s = summarizeCall([start, ev("QUEUE_ENTER", 5), ev("HANGUP", 30, { complete: true, waitSec: 25 })]);
  assert.equal(s.outcome, "ABANDONED");
  assert.equal(s.handling, "PENDING");
  assert.equal(s.waitSec, 25);
});

test("מעבר בין נציגים: נענתה אצל השני, ולא נדרש טיפול", () => {
  const s = summarizeCall([
    start,
    ev("AGENT_ATTEMPT", 5, { agentName: "א", result: "no_answer" }),
    ev("AGENT_ATTEMPT", 15, { agentName: "ב", result: "answered", agentPhone: "0500000002" }),
    ev("HANGUP", 90),
  ]);
  assert.equal(s.outcome, "ANSWERED");
  assert.equal(s.agentName, "ב");
  assert.equal(s.handling, "NONE");
});

test("לא נענתה, תפוס, נדחתה, הודעה קולית", () => {
  const run = (...results: EventData["result"][]) =>
    summarizeCall([start, ...results.map((result, i) => ev("AGENT_ATTEMPT", i + 1, { result })), ev("HANGUP", 30)]).outcome;
  assert.equal(run("busy", "no_answer"), "NO_ANSWER");
  assert.equal(run("busy", "busy"), "BUSY");
  assert.equal(run("rejected"), "REJECTED");
  const vm = summarizeCall([start, ev("VOICEMAIL", 10, { recordingRef: "x" }), ev("HANGUP", 30)]);
  assert.equal(vm.outcome, "VOICEMAIL");
  assert.equal(vm.handling, "PENDING");
});

test("סדר הגעת האירועים לא משנה את התוצאה", () => {
  const events = [start, ev("EXTENSION_ENTER", 2, { topic: "הזמנות" }), ev("QUEUE_ENTER", 5), ev("AGENT_ANSWER", 9, { agentName: "א" }), ev("HANGUP", 50)];
  assert.deepEqual(summarizeCall([...events].reverse()), summarizeCall(events));
});

test("נשמרים רק שדות מותרים: הקשות ופרמטרים אחרים נזרקים", () => {
  assert.deepEqual(cleanData({ extension: "1", pin: "1234", ApiPhone: "0500000000", val_1: "9999", waitSec: -1, result: "x" }), { extension: "1" });
});

test("CSV: תא שמתחיל בתו נוסחה מנוטרל, ומסננים לא תקינים נזרקים", () => {
  assert.equal(csvCell("=1+1"), '"\'=1+1"');
  assert.equal(csvCell('א"ב'), '"א""ב"');
  const f = parseCallFilters(new URLSearchParams({ outcome: "toString", from: "2026-99-99x", tab: "nope", handling: "PENDING" }));
  assert.deepEqual([f.outcome, f.from, f.tab, f.handling], [undefined, undefined, "all", "PENDING"]);
});
