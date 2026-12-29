import type { PrismaClient } from "@/generated/prisma/client";
import { detachMovedEvents, ingestCall } from "@/lib/calls/ingest";
import { cleanData } from "@/lib/calls/summary";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { YemotError, yemotClientFromEnv, type YemotClient } from "@/lib/calls/yemot/client";
import { matchVoicemails, parseYemotCalls, type ParsedCall } from "@/lib/calls/yemot/parse";

const STATE_KEY = "callLogSync";
/** סוגי הפניות שההקלטה שלהן היא הודעה (לא הקלטות שם של הרשמה) */
const MESSAGE_KINDS = ["MESSAGE", "CANCEL_TRANSACTION", "PASSWORD_RESET"];
/** להעלות כשמשתנה הפענוח: הסבב הבא קורא שוב את כל ההיסטוריה ומתקן שיחות שכבר נקלטו */
const PARSER_VERSION = 3;

export type SyncState = { at: string; ok: boolean; error?: string; changed: number; fullDoneAt?: string; version?: number };

export async function readSyncState(db: PrismaClient): Promise<SyncState | null> {
  const row = await db.systemSetting.findUnique({ where: { key: STATE_KEY } });
  try {
    return row ? (JSON.parse(row.value) as SyncState) : null;
  } catch {
    return null;
  }
}

/** חודשי הדוחות לקריאה: כל ההיסטוריה, או החודש הנוכחי (ובתחילת חודש גם הקודם) */
async function months(client: YemotClient, full: boolean, now: Date): Promise<string[]> {
  const files = (await client.listFiles("/Log")).map((f) => /^LogFolderEnterExit-(\d{4}-\d{2})\.ymgr$/.exec(f.name)?.[1]).filter((m): m is string => !!m);
  if (full) return files.sort();
  const today = jerusalemTodayIso(now);
  const [y, m, d] = today.split("-").map(Number);
  const wanted = [today.slice(0, 7), ...(d <= 2 ? [new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7)] : [])];
  return files.filter((f) => wanted.includes(f)).sort();
}

const stable = (data: unknown) => JSON.stringify(Object.entries(cleanData((data ?? {}) as Record<string, unknown>)).sort());

/** רק שיחות שיש בהן אירוע חדש או שהשתנה. כך סנכרון חוזר כמעט לא כותב למסד */
async function changedCalls(db: PrismaClient, calls: ParsedCall[]) {
  const rows = await db.callLog.findMany({
    where: { provider: "yemot", providerCallId: { in: calls.map((c) => c.providerCallId) } },
    select: { providerCallId: true, events: { select: { dedupeKey: true, data: true } } },
  });
  const known = new Map(rows.map((r) => [r.providerCallId, new Map(r.events.map((e) => [e.dedupeKey, stable(e.data)]))]));
  return calls.filter((c) => c.events.some((e) => known.get(c.providerCallId)?.get(`${e.source}:${e.type}:${e.key}`) !== stable(e.data)));
}

async function run(db: PrismaClient, client: YemotClient, now: Date): Promise<SyncState> {
  const previous = await readSyncState(db);
  const full = !previous?.fullDoneAt || previous.version !== PARSER_VERSION;
  let state: SyncState;
  try {
    const visits = [];
    for (const month of await months(client, full, now)) visits.push(...(await client.report(`/Log/LogFolderEnterExit-${month}.ymgr`)));
    const calls = parseYemotCalls(visits, await client.report("/Log/LogRouting.ymgr"));
    matchVoicemails(calls, await db.lineInquiry.findMany({
      where: { kind: { in: MESSAGE_KINDS }, recordingPath: { not: null } },
      select: { recordingPath: true, nameRecordingPath: true, callbackPhone: true, callerPhone: true, callId: true, createdAt: true },
    }));
    // מקטע שאוחד לשיחה אחרת ונקלט בעבר כשיחה נפרדת. רשומה שטופלה ידנית או שיש בה הערה אינה נמחקת
    await db.callLog.deleteMany({ where: { provider: "yemot", providerCallId: { in: calls.flatMap((c) => c.absorbed) }, handlingManual: false, notes: { none: {} } } });
    const voicemails = calls.flatMap((c) => c.events.filter((e) => e.type === "VOICEMAIL").map((e) => ({ providerCallId: c.providerCallId, dedupeKey: `${e.source}:${e.type}:${e.key}` })));
    await detachMovedEvents(db, "yemot", voicemails);
    const changed = await changedCalls(db, calls);
    let failed = 0;
    for (const call of changed) {
      // שיחה אחת פגומה לא עוצרת את האחרות; היא תנוסה שוב בסבב הבא
      await ingestCall(db, { provider: "yemot", ...call }).catch(() => failed++);
    }
    state = { at: now.toISOString(), ok: !failed, error: failed ? `ingest_failed:${failed}` : undefined, changed: changed.length - failed, fullDoneAt: previous?.fullDoneAt ?? (failed ? undefined : now.toISOString()), version: failed ? previous?.version : PARSER_VERSION };
  } catch (error) {
    const code = error instanceof YemotError ? error.code : "internal";
    console.error(`[calls] sync failed: ${code}`);
    state = { at: now.toISOString(), ok: false, error: code, changed: 0, fullDoneAt: previous?.fullDoneAt, version: previous?.version };
  }
  const value = JSON.stringify(state);
  await db.systemSetting.upsert({ where: { key: STATE_KEY }, create: { key: STATE_KEY, value }, update: { value } });
  return state;
}

let running: Promise<SyncState> | null = null;

/** סנכרון אחד בכל רגע בתהליך. בין תהליכים אין צורך בנעילה: הקליטה אידמפוטנטית */
export function syncYemotCalls(db: PrismaClient, client: YemotClient | null = yemotClientFromEnv(), now = new Date()): Promise<SyncState> | null {
  if (!client) return null;
  running ??= run(db, client, now).finally(() => {
    running = null;
  });
  return running;
}
