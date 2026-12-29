import { test } from "node:test";
import assert from "node:assert/strict";
import { summarizeCall } from "@/lib/calls/summary";
import { matchVoicemails, parseYemotCalls, parseYemotTime, type LineMessage, type Row } from "@/lib/calls/yemot/parse";
import { createYemotClient, YemotError } from "@/lib/calls/yemot/client";

const visit = (CallId: string, Folder: string, EnterTime: string, ExitTime: string, more: Row = {}): Row => ({ CallId, Folder, EnterTime, ExitTime, EnterDate: "27/12/2026", Phone: "0501111111", IncomingDID: "0831111111", ...more });
const route = (Folder: string, Time: string, DialStatus: string, more: Row = {}): Row => ({ Folder, Time, DialStatus, Date: "27/12/2026", Phone: "0501111111", Routing: "0532222222", ...more });
/** שורת ניתוב ישנה שקובעת מאיזה מועד היומן מכסה */
const coverage = route("1", "00:00:01", "CANCEL", { Phone: "0509999999", Date: "20/12/2026" });
const one = (visits: Row[], routing: Row[]) => {
  const calls = parseYemotCalls(visits, [coverage, ...routing]);
  assert.equal(calls.length, 1);
  return { call: calls[0], s: summarizeCall(calls[0].events) };
};

test("שעון ישראל, כולל שניות; קלט לא תקין אינו מומצא", () => {
  assert.equal(parseYemotTime("27/12/2026", "14:18:03")?.toISOString(), "2026-12-27T12:18:03.000Z");
  assert.equal(parseYemotTime("15/08/2026", "14:18:03")?.toISOString(), "2026-08-15T11:18:03.000Z");
  assert.equal(parseYemotTime("", "14:18"), null);
});

test("נציג ענה: המתנה וזמן שיחה מתוך DialTime ו-AnswerTime", () => {
  const { s } = one([visit("a", "1", "10:44:49", "10:50:51")], [route("1", "10:50:51", "ANSWER", { DialTime: "365", AnswerTime: "352" })]);
  assert.equal(s.outcome, "ANSWERED");
  assert.equal(s.waitSec, 10);
  assert.equal(s.talkSec, 352);
  assert.equal(s.agentPhone, "0532222222");
  assert.equal(s.handling, "NONE");
});

test("אין מענה בנציג ראשון וניתוק אצל השני: שיחה אחת, ניתוק בהמתנה, ממתינה לטיפול", () => {
  const { call, s } = one(
    [visit("a", "1", "14:17:33", "14:18:03"), visit("b", "1/2", "14:18:03", "14:18:10")],
    [route("1", "14:18:03", "NOANSWER"), route("1/2", "14:18:10", "CANCEL")],
  );
  assert.equal(call.providerCallId, "a");
  assert.equal(s.outcome, "ABANDONED");
  assert.equal(s.handling, "PENDING");
  assert.equal(s.durationSec, 37);
});

test("נציג שני ענה אחרי שהראשון לא", () => {
  const { s } = one(
    [visit("a", "1", "14:17:33", "14:18:03"), visit("b", "1/2", "14:18:03", "14:22:11")],
    [route("1", "14:18:03", "NOANSWER"), route("1/2", "14:22:11", "ANSWER", { DialTime: "282", AnswerTime: "222", Routing: "0583333333" })],
  );
  assert.equal(s.outcome, "ANSWERED");
  assert.equal(s.agentPhone, "0583333333");
});

test("כל הנציגים תפוסים / לא ענו", () => {
  assert.equal(one([visit("a", "1", "10:00:00", "10:00:05")], [route("1", "10:00:05", "BUSY")]).s.outcome, "BUSY");
  assert.equal(one([visit("a", "1", "10:00:00", "10:00:30")], [route("1", "10:00:30", "NOANSWER")]).s.outcome, "NO_ANSWER");
});

test("שיחה במערכת הטלפונית בלבד היא מענה עצמי ולא שיחה שלא נענתה", () => {
  const { s } = one([visit("a", "2", "10:00:00", "10:02:00")], []);
  assert.equal(s.outcome, "SELF_SERVICE");
  assert.equal(s.handling, "NONE");
});

test("אין שורת ניתוב מתאימה או לפני תחילת היומן: תוצאה לא ידועה, בלי ניחוש", () => {
  assert.equal(one([visit("a", "1", "10:00:00", "10:00:30")], []).s.outcome, "UNKNOWN");
  const old = one([visit("a", "1", "10:00:00", "10:00:30", { EnterDate: "01/12/2026" })], []).s;
  assert.equal(old.outcome, "UNKNOWN");
  assert.deepEqual(old.topics, []);
});

test("שתי שיחות מאותו מספר ושיחות מקבילות נשארות נפרדות", () => {
  const calls = parseYemotCalls(
    [visit("a", "2", "10:00:00", "10:00:10"), visit("b", "2", "10:00:14", "10:00:20"), visit("c", "2", "10:00:05", "10:00:30", { Phone: "0524444444" })],
    [],
  );
  assert.equal(calls.length, 3);
});

test("העברה מהמענה הטלפוני לשירות לקוחות באותה שנייה היא שיחה אחת", () => {
  const { call, s } = one([visit("a", "2", "10:36:46", "10:36:46"), visit("b", "1", "10:36:46", "10:36:48")], [route("1", "10:36:48", "CANCEL")]);
  assert.equal(call.providerCallId, "a");
  assert.deepEqual(call.absorbed, ["b"]);
  assert.equal(s.outcome, "ABANDONED");
});

test("שהות שחצתה חצות", () => {
  assert.equal(one([visit("a", "2", "23:59:50", "00:00:10")], []).s.durationSec, 20);
});

/** פנייה שאושרה; השעה בשעון UTC (ישראל בדצמבר: UTC+2) */
const message = (file: string, utc: string, more: Partial<LineMessage> = {}): LineMessage => ({
  recordingPath: `/99/inquiries/${file}`, nameRecordingPath: null, callbackPhone: null, callerPhone: "0501111111", callId: null, createdAt: new Date(`2026-12-27T${utc}Z`), ...more,
});

test("הודעה משויכת לשיחה לפי מזהה, גם של מקטע שאוחד, עם שם ומספר לחזרה", () => {
  const calls = parseYemotCalls([visit("a", "2", "10:00:00", "10:00:20"), visit("b", "3/2", "10:00:20", "10:01:30")], []);
  matchVoicemails(calls, [message("L1.wav", "08:01:00", { callId: "b", nameRecordingPath: "/99/inquiries/nameL2.wav", callbackPhone: "0524444444" })]);
  const s = summarizeCall(calls[0].events);
  assert.deepEqual([s.outcome, s.handling, s.recordingRef], ["VOICEMAIL", "PENDING", "99/inquiries/L1.wav"]);
  const data = calls[0].events.find((e) => e.type === "VOICEMAIL")!.data!;
  assert.deepEqual([data.nameRecordingRef, data.callbackPhone], ["99/inquiries/nameL2.wav", "0524444444"]);
});

test("פנייה ישנה בלי מזהה משויכת לשיחה שבזמנה נשמרה, ולא לקודמת; בלי שיחה מתאימה אינה משויכת", () => {
  const calls = parseYemotCalls([visit("a", "2", "11:52:56", "11:55:45"), visit("b", "2", "11:55:58", "11:57:11")], []);
  matchVoicemails(calls, [message("L1.wav", "09:56:40"), message("L2.wav", "12:00:00"), message("L3.wav", "09:56:40", { callId: "other" })]);
  assert.deepEqual(calls.map((c) => summarizeCall(c.events).outcome), ["SELF_SERVICE", "VOICEMAIL"]);
  assert.equal(calls[1].events.filter((e) => e.type === "VOICEMAIL").length, 1);
});

test("הלקוח שולח את המפתח בכותרת בלבד, ושגיאה לא חושפת אותו", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const client = createYemotClient("SECRET-KEY", (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return Response.json({ responseStatus: "FORBIDDEN", messageCode: "API_KEY_ACL_REJECT" });
  }) as typeof fetch);
  await assert.rejects(client.report("/Log/LogRouting.ymgr"), (e: YemotError) => e.code === "RenderYMGRFile: API_KEY_ACL_REJECT" && !e.message.includes("SECRET"));
  assert.ok(!seen[0].url.includes("SECRET") && !String(seen[0].init.body).includes("SECRET"));
});
