import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { jerusalemDayEnd, jerusalemDayStart } from "@/lib/jerusalem-time";
import { readSyncState } from "@/lib/calls/yemot/sync";
import { yemotClientFromEnv } from "@/lib/calls/yemot/client";
import { CALL_TABS, HANDLING_LABELS, MISSED_OUTCOMES, OUTCOME_LABELS, formatDuration, type CallTab, type Handling, type Outcome } from "@/lib/calls/labels";

export const CALLS_PAGE_SIZE = 50;
export const CSV_LIMIT = 5000;

export type CallFilters = { q?: string; from?: string; to?: string; outcome?: Outcome; agent?: string; handling?: Handling; userId?: string; tab: CallTab };

const isDate = (v: string | null): v is string => !!v && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const oneOf = <T extends string>(v: string | null, allowed: object): T | undefined => (v && Object.hasOwn(allowed, v) ? (v as T) : undefined);

export function parseCallFilters(params: URLSearchParams): CallFilters {
  const from = params.get("from");
  const to = params.get("to");
  return {
    q: params.get("q")?.trim().slice(0, 60) || undefined,
    from: isDate(from) ? from : undefined,
    to: isDate(to) ? to : undefined,
    outcome: oneOf<Outcome>(params.get("outcome"), OUTCOME_LABELS),
    agent: params.get("agent")?.slice(0, 200) || undefined,
    handling: oneOf<Handling>(params.get("handling"), HANDLING_LABELS),
    userId: params.get("userId")?.slice(0, 40) || undefined,
    tab: CALL_TABS.find((t) => t.id === params.get("tab"))?.id ?? "all",
  };
}

const TAB_WHERE: Record<CallTab, Prisma.CallLogWhereInput> = {
  all: {},
  // "לא נענו" = ביקשו נציג ולא קיבלו מענה. מענה עצמי אינו שיחה שלא נענתה
  missed: { agentRequested: true, outcome: { in: MISSED_OUTCOMES } },
  answered: { outcome: "ANSWERED" },
  self: { outcome: "SELF_SERVICE" },
  pending: { handling: "PENDING" },
};

/** המסננים בלי הלשונית (לכרטיסי הסיכום) */
export function baseWhere(f: CallFilters): Prisma.CallLogWhereInput {
  const and: Prisma.CallLogWhereInput[] = [];
  if (f.userId) and.push({ userId: f.userId });
  if (f.q) {
    const or: Prisma.CallLogWhereInput[] = [{ user: { name: { contains: f.q, mode: "insensitive" } } }];
    if (/^[\d\s+()-]+$/.test(f.q)) {
      const digits = f.q.replace(/\D/g, "").replace(/^972/, "0");
      if (digits) or.push({ callerPhone: { contains: digits } });
    }
    and.push({ OR: or });
  }
  if (f.from) and.push({ startedAt: { gte: jerusalemDayStart(f.from) } });
  if (f.to) and.push({ startedAt: { lte: jerusalemDayEnd(f.to) } });
  if (f.outcome) and.push({ outcome: f.outcome });
  if (f.agent) and.push({ agentName: f.agent });
  if (f.handling) and.push({ handling: f.handling });
  return { AND: and };
}

export const listWhere = (f: CallFilters): Prisma.CallLogWhereInput => ({ AND: [baseWhere(f), TAB_WHERE[f.tab]] });

const listInclude = { user: { select: { id: true, name: true } } } satisfies Prisma.CallLogInclude;
export const ORDER: Prisma.CallLogOrderByWithRelationInput[] = [{ startedAt: "desc" }, { id: "desc" }];

export async function listCalls(db: PrismaClient, f: CallFilters, page: number) {
  const base = baseWhere(f);
  const where = listWhere(f);
  const [calls, total, all, answered, self, pending, agents] = await Promise.all([
    db.callLog.findMany({ where, include: listInclude, orderBy: ORDER, skip: (page - 1) * CALLS_PAGE_SIZE, take: CALLS_PAGE_SIZE }),
    db.callLog.count({ where }),
    db.callLog.count({ where: base }),
    db.callLog.count({ where: { AND: [base, TAB_WHERE.answered] } }),
    db.callLog.count({ where: { AND: [base, TAB_WHERE.self] } }),
    db.callLog.count({ where: { AND: [base, TAB_WHERE.pending] } }),
    db.callLog.findMany({ where: { agentName: { not: null } }, distinct: ["agentName"], select: { agentName: true }, orderBy: { agentName: "asc" } }),
  ]);
  return { calls, total, pageSize: CALLS_PAGE_SIZE, stats: { total: all, answered, self, pending }, agents: agents.map((a) => a.agentName as string), sync: { configured: yemotClientFromEnv() !== null, state: await readSyncState(db) } };
}

const csvDate = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** תא CSV: ערך שמתחיל בתו נוסחה מקבל גרש, כדי שגיליון לא יריץ אותו */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function callsCsv(db: PrismaClient, f: CallFilters): Promise<string> {
  const calls = await db.callLog.findMany({ where: listWhere(f), include: listInclude, orderBy: ORDER, take: CSV_LIMIT });
  const header = ["תאריך ושעה", "מתקשר", "מספר טלפון", "נושא הפנייה", "משך השיחה", "תוצאת השיחה", "סטטוס טיפול", "נציג"];
  const rows = calls.map((c) => [
    csvDate.format(c.startedAt),
    c.user?.name ?? "לקוח לא רשום",
    c.callerPhone ?? "מספר חסוי",
    c.topics.join(", "),
    c.durationSec == null ? "" : formatDuration(c.durationSec),
    OUTCOME_LABELS[c.outcome],
    HANDLING_LABELS[c.handling],
    c.agentName ?? "",
  ]);
  // BOM: כדי ש-Excel יציג עברית
  return "\uFEFF" + [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
}

export async function setHandling(db: PrismaClient, callId: string, handling: Handling, admin: { id: string; name: string }) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CallLog" WHERE id = ${callId} FOR UPDATE`;
    const call = await tx.callLog.findUnique({ where: { id: callId }, select: { handling: true } });
    if (!call) return false;
    if (call.handling === handling) return true;
    await tx.callLog.update({ where: { id: callId }, data: { handling, handlingManual: true, handledById: admin.id, handledByName: admin.name, handledAt: new Date() } });
    await tx.callNote.create({ data: { callId, authorId: admin.id, authorName: admin.name, fromStatus: call.handling, toStatus: handling } });
    return true;
  });
}
