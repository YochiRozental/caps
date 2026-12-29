/**
 * הפיכת דוחות ימות לשיחות. מבוסס על דוחות אמיתיים מהקו:
 *  - LogFolderEnterExit-YYYY-MM: שורה לכל שהות בשלוחה (CallId, Phone, IncomingDID, Folder, EnterDate/Time, ExitTime, TimeTotal).
 *  - LogRouting: שורה לכל ניסיון חיוג לנציג (Phone, Folder, Date/Time בסיום, DialStatus, Routing, DialTime, AnswerTime). אין בה CallId.
 *  - העברה פנימית בקו (routing_end_goto, או go_to_folder ממודול ה-API, למשל 2 -> 1) מקבלת CallId חדש, ולכן החלקים
 *    מאוחדים כאן לשיחה אחת. בדוחות האמיתיים ההמשך מתחיל באותה שנייה, וחיוג חוזר אורך 4 שניות לפחות.
 */
import { jerusalemWallInstant } from "@/lib/jerusalem-time";
import type { CallEventInput, EventData } from "@/lib/calls/summary";

export type Row = Record<string, string | undefined>;
export type ParsedCall = { providerCallId: string; callerPhone: string; dialedNumber: string; events: CallEventInput[]; absorbed: string[] };

const DIAL_STATUS: Record<string, EventData["result"]> = { ANSWER: "answered", NOANSWER: "no_answer", BUSY: "busy", CANCEL: "canceled", HangupBeforeDial: "canceled" };

/** "dd/MM/yyyy" + "HH:mm[:ss]" בשעון ישראל. null אם לא תקין */
export function parseYemotTime(date: string | undefined, time: string | undefined): Date | null {
  const d = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(date ?? "");
  const t = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(time ?? "");
  if (!d || !t) return null;
  return new Date(jerusalemWallInstant(`${d[3]}-${d[2]}-${d[1]}`, Number(t[1]) * 60 + Number(t[2])).getTime() + Number(t[3] ?? 0) * 1000);
}

type Visit = { callId: string; phone: string; did: string; folder: string; start: number; end: number; title?: string; attempts: Row[] };

const topicOf = (folder: string, routing: Set<string>, title?: string) => title || (routing.has(folder) ? "שירות לקוחות" : folder === "2" ? "מערכת טלפונית" : undefined);

export function parseYemotCalls(visitRows: Row[], routingRows: Row[]): ParsedCall[] {
  const visits: Visit[] = [];
  for (const r of visitRows) {
    const start = parseYemotTime(r.EnterDate, r.EnterTime)?.getTime();
    let end = parseYemotTime(r.EnterDate, r.ExitTime)?.getTime();
    if (!r.CallId || !r.Folder || start === undefined || end === undefined) continue;
    if (end < start) end += 24 * 3600_000; // השהות חצתה חצות
    visits.push({ callId: r.CallId, phone: r.Phone ?? "", did: r.IncomingDID ?? "", folder: r.Folder, start, end, title: r.PathTitle, attempts: [] });
  }
  visits.sort((a, b) => a.start - b.start || a.end - b.end);

  // התאמת ניסיון חיוג לשהות: אותו טלפון ושלוחה, והסיום הקרוב ביותר (עד 10 שניות). כל שורה מותאמת פעם אחת
  const routingFolders = new Set<string>();
  let coverageStart = Infinity;
  for (const r of routingRows) {
    const at = parseYemotTime(r.Date, r.Time)?.getTime();
    if (at === undefined || !r.Folder) continue;
    routingFolders.add(r.Folder);
    coverageStart = Math.min(coverageStart, at - 3600_000);
    let best: Visit | undefined;
    for (const v of visits) {
      if (v.phone !== (r.Phone ?? "") || v.folder !== r.Folder || Math.abs(v.end - at) > 10_000 || v.attempts.length) continue;
      if (!best || Math.abs(v.end - at) < Math.abs(best.end - at)) best = v;
    }
    best?.attempts.push(r);
  }

  const byCallId = new Map<string, Visit[]>();
  for (const v of visits) (byCallId.get(v.callId) ?? byCallId.set(v.callId, []).get(v.callId)!).push(v);

  // איחוד חלקים: מקטע מאותו מספר שהתחיל מיד כשהקודם הסתיים
  const chains: Visit[][] = [];
  for (const group of byCallId.values()) {
    const first = group[0];
    const parent = first.phone
      ? chains.find((c) => {
          const last = c[c.length - 1];
          const gap = first.start - last.end;
          return last.phone === first.phone && last.did === first.did && gap >= -2000 && gap <= 2000;
        })
      : undefined;
    if (parent) parent.push(...group);
    else chains.push([...group]);
  }

  return chains.map((chain) => {
    const events: CallEventInput[] = [];
    const add = (type: CallEventInput["type"], at: number, key: string, data: EventData = {}) => events.push({ source: "yemot", type, occurredAt: new Date(at), key, data });
    let complete = true;
    let waitSec: number | undefined;
    for (const v of chain) {
      const vKey = `${v.callId}:${v.folder}:${v.start}`;
      // לפני תחילת יומן הניתוב השלוחות היו אחרות: בלי כותרת מימות לא מייחסים נושא
      const topic = v.start < coverageStart ? v.title : topicOf(v.folder, routingFolders, v.title);
      add("EXTENSION_ENTER", v.start, vKey, { extension: v.folder, topic });
      if (!routingFolders.has(v.folder)) continue;
      // לפני תחילת יומן הניתוב אין מידע אם השלוחה חייגה לנציג: לא מסיקים
      if (v.start < coverageStart) {
        complete = false;
        continue;
      }
      add("QUEUE_ENTER", v.start, vKey, {});
      if (!v.attempts.length) complete = false;
      for (const a of v.attempts) {
        const result = DIAL_STATUS[a.DialStatus ?? ""];
        if (!result) complete = false;
        // AnswerTime = משך השיחה עם הנציג. DialTime נמדד מתחילת השיחה כולה (כולל המענה וניסיונות קודמים), ולכן ההמתנה מחושבת מהשהות בשלוחה
        const talk = Number(a.AnswerTime);
        const answered = result === "answered" && Number.isInteger(talk);
        const waited = Math.max(0, Math.round((v.end - v.start) / 1000) - (answered ? talk : 0));
        waitSec = (waitSec ?? 0) + waited;
        add("AGENT_ATTEMPT", v.end, `${vKey}:${a.Time}:${a.Routing ?? ""}`, { result, agentPhone: a.Routing || undefined, talkSec: answered ? talk : undefined, extension: v.folder });
      }
    }
    const first = chain[0];
    const last = chain.reduce((a, b) => (b.end >= a.end ? b : a));
    events.unshift({ source: "yemot", type: "CALL_START", occurredAt: new Date(first.start), key: "yemot", data: {} });
    add("HANGUP", last.end, `${last.callId}:${last.end}`, { complete, waitSec });
    const absorbed = [...new Set(chain.map((v) => v.callId))].filter((id) => id !== first.callId);
    return { providerCallId: first.callId, callerPhone: first.phone, dialedNumber: first.did, events, absorbed };
  });
}

/** פנייה מוקלטת שאושרה במענה (LineInquiry) */
export type LineMessage = {
  recordingPath: string | null;
  nameRecordingPath: string | null;
  callbackPhone: string | null;
  callerPhone: string | null;
  callId: string | null;
  createdAt: Date;
};

/**
 * שיוך ההודעות לשיחות. מקור ההודעה הוא הפנייה שאושרה ולא תיקיית ההקלטות, שבה נשארות גם הקלטות שנדחו או ננטשו.
 * לפי מזהה השיחה (גם של מקטע שאוחד), ובפניות ישנות בלי מזהה לפי המספר המתקשר ומועד השמירה.
 */
export function matchVoicemails(calls: ParsedCall[], messages: LineMessage[]): void {
  for (const m of messages) {
    if (!m.recordingPath) continue;
    const at = m.createdAt.getTime();
    const call = m.callId
      ? calls.find((c) => c.providerCallId === m.callId || c.absorbed.includes(m.callId!))
      : calls.find((c) => {
          const times = c.events.filter((e) => e.type !== "VOICEMAIL").map((e) => e.occurredAt.getTime());
          // שעוני ימות והמסד אינם זהים לשנייה
          return c.callerPhone === m.callerPhone && at >= Math.min(...times) - 5_000 && at <= Math.max(...times) + 5_000;
        });
    const ref = (path: string) => path.replace(/^\//, "");
    call?.events.push({
      source: "yemot",
      type: "VOICEMAIL",
      occurredAt: m.createdAt,
      key: m.recordingPath.split("/").at(-1)!,
      data: { recordingRef: ref(m.recordingPath), nameRecordingRef: m.nameRecordingPath ? ref(m.nameRecordingPath) : undefined, callbackPhone: m.callbackPhone ?? undefined },
    });
  }
}
