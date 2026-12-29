import { MISSED_OUTCOMES, type Handling, type Outcome } from "@/lib/calls/labels";

export const EVENT_TYPES = ["CALL_START", "EXTENSION_ENTER", "QUEUE_ENTER", "AGENT_ATTEMPT", "AGENT_ANSWER", "VOICEMAIL", "ERROR", "HANGUP"] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** השדות היחידים שנשמרים על אירוע. כל שדה אחר (כולל הקשות של המתקשר) נזרק */
export type EventData = {
  extension?: string;
  topic?: string;
  agentName?: string;
  agentPhone?: string;
  result?: "answered" | "no_answer" | "busy" | "rejected" | "canceled";
  waitSec?: number;
  talkSec?: number;
  recordingRef?: string;
  /** בהודעה שהושארה: המספר שאושר לחזרה והקלטת השם */
  callbackPhone?: string;
  nameRecordingRef?: string;
  /** המקור מכסה את כל מסלול השיחה (כולל תור ונציגים). רק אז אפשר להסיק מהיעדר בקשת נציג או מענה */
  complete?: boolean;
};

export type CallEventInput = { source: string; type: EventType; occurredAt: Date; data?: EventData; key?: string };

const STRING_FIELDS = ["extension", "topic", "agentName", "agentPhone", "recordingRef", "callbackPhone", "nameRecordingRef"] as const;
const RESULTS = ["answered", "no_answer", "busy", "rejected", "canceled"];

export function cleanData(data: Record<string, unknown> | undefined): EventData {
  const out: Record<string, unknown> = {};
  if (!data) return out;
  for (const k of STRING_FIELDS) if (typeof data[k] === "string" && data[k]) out[k] = (data[k] as string).slice(0, 200);
  for (const k of ["waitSec", "talkSec"]) if (Number.isInteger(data[k]) && (data[k] as number) >= 0) out[k] = data[k];
  if (typeof data.result === "string" && RESULTS.includes(data.result)) out.result = data.result;
  if (typeof data.complete === "boolean") out.complete = data.complete;
  return out as EventData;
}

/** סיכום שיחה מתוך כל האירועים שלה. פונקציה טהורה: אותם אירועים בכל סדר נותנים אותה תוצאה */
export function summarizeCall(events: { type: string; occurredAt: Date; data?: unknown }[]) {
  const sorted = [...events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const data = sorted.map((e) => ({ type: e.type, at: e.occurredAt, d: cleanData((e.data ?? undefined) as Record<string, unknown> | undefined) }));
  const of = (type: EventType) => data.filter((e) => e.type === type);

  const startedAt = sorted[0].occurredAt;
  const hangups = of("HANGUP");
  const endedAt = hangups.length ? hangups[hangups.length - 1].at : null;
  const attempts = of("AGENT_ATTEMPT");
  const answer = of("AGENT_ANSWER")[0] ?? attempts.find((a) => a.d.result === "answered");
  const voicemail = of("VOICEMAIL")[0];
  const queued = of("QUEUE_ENTER");
  const agentRequested = Boolean(queued.length || attempts.length || answer);
  // המידע העדכני קובע: שיחה שהתארכה אחרי סנכרון קודם לא נשארת "מלאה" בגלל חלק ישן
  const complete = [...data].reverse().find((e) => e.d.complete !== undefined)?.d.complete === true;
  const results = attempts.map((a) => a.d.result);

  let outcome: Outcome;
  if (voicemail) outcome = "VOICEMAIL";
  else if (answer) outcome = "ANSWERED";
  else if (of("ERROR").length) outcome = "ERROR";
  else if (!endedAt) outcome = "ACTIVE";
  else if (results.length && results.every((r) => r === "busy")) outcome = "BUSY";
  else if (results.length && results.every((r) => r === "rejected")) outcome = "REJECTED";
  else if (results.at(-1) === "canceled") outcome = "ABANDONED";
  else if (results.includes("no_answer")) outcome = "NO_ANSWER";
  else if (!complete) outcome = "UNKNOWN";
  else outcome = agentRequested ? "ABANDONED" : "SELF_SERVICE";

  const handling: Handling = outcome === "VOICEMAIL" || (agentRequested && (MISSED_OUTCOMES.includes(outcome) || outcome === "ERROR")) ? "PENDING" : "NONE";
  const last = <K extends keyof EventData>(k: K): EventData[K] | null => [...data].reverse().find((e) => e.d[k] !== undefined)?.d[k] ?? null;

  return {
    startedAt,
    endedAt,
    durationSec: endedAt && of("CALL_START").length ? Math.round((endedAt.getTime() - startedAt.getTime()) / 1000) : null,
    outcome,
    handling,
    agentRequested,
    waitSec: last("waitSec"),
    talkSec: last("talkSec"),
    // ימות מדווחת מספר בלבד: בלי שם ידוע, הנציג מזוהה לפי המספר
    agentName: answer?.d.agentName ?? answer?.d.agentPhone ?? null,
    agentPhone: answer?.d.agentPhone ?? null,
    topics: [...new Set(data.map((e) => e.d.topic).filter((t): t is string => Boolean(t)))],
    recordingRef: last("recordingRef"),
  };
}
