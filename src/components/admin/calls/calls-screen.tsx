"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, EmptyState, Icon, Loading, StatCard } from "@/components/ui";
import { Pager } from "@/components/table-filter";
import { onTablistKeyDown, tabPanelProps, tabProps } from "@/components/a11y/tabs";
import { CALL_TABS, HANDLING_LABELS, OUTCOME_LABELS, callsChangedEvent, formatDuration, type CallTab } from "@/lib/calls/labels";
import { CallDialog } from "./call-dialog";
import { HANDLING_CLASSES, OUTCOME_CLASSES, callDateFmt, callerName, type CallRow } from "./shared";

type Result = { calls: CallRow[]; total: number; pageSize: number; stats: { total: number; answered: number; self: number; pending: number }; agents: string[]; sync: { configured: boolean; state: { at: string; ok: boolean } | null } };

const EMPTY = { q: "", from: "", to: "", outcome: "", agent: "", handling: "" };
const TAB_IDS = CALL_TABS.map((t) => t.id);
/** רענון אוטומטי של הרשימה המוצגת */
const REFRESH_MS = 60_000;

/** יומן השיחות. עם userId: היסטוריית השיחות של לקוח אחד (בלי כרטיסי סיכום וחיפוש לקוח) */
export function CallsScreen({ userId }: { userId?: string }) {
  const [filters, setFilters] = useState(EMPTY);
  const [tab, setTab] = useState<CallTab>("all");
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Result | null>(null);
  const [error, setError] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  const query = useMemo(() => {
    const params = new URLSearchParams({ tab, ...(userId ? { userId } : {}) });
    for (const [k, v] of Object.entries(filters)) if (v) params.set(k, v);
    return params.toString();
  }, [filters, tab, userId]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/admin/calls?${query}&page=${page}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        setData(await res.json());
        setError(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true);
      });
    return () => controller.abort();
  }, [query, page, version]);

  useEffect(() => {
    const timer = setInterval(reload, REFRESH_MS);
    return () => clearInterval(timer);
  }, [reload]);

  async function syncNow() {
    setSyncing(true);
    setSyncError(null);
    const res = await fetch("/api/admin/calls/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => null);
    if (!res?.ok) setSyncError((await res?.json().catch(() => null))?.error ?? "הסנכרון נכשל");
    setSyncing(false);
    reload();
    window.dispatchEvent(new Event(callsChangedEvent));
  }

  const syncText = !data
    ? ""
    : !data.sync.configured
      ? "החיבור לימות המשיח לא מוגדר בסביבה הזו."
      : !data.sync.state
        ? "טרם בוצע סנכרון."
        : `סנכרון אחרון: ${callDateFmt.format(new Date(data.sync.state.at))}${data.sync.state.ok ? "" : " (נכשל, יבוצע ניסיון נוסף)"}`;

  const set = (patch: Partial<typeof EMPTY>) => {
    setFilters((f) => ({ ...f, ...patch }));
    setPage(1);
  };
  const selectTab = (id: string) => {
    setTab(id as CallTab);
    setPage(1);
  };

  const selects: { key: "outcome" | "agent" | "handling"; label: string; options: [string, string][] }[] = [
    { key: "outcome", label: "תוצאת שיחה", options: Object.entries(OUTCOME_LABELS) },
    { key: "agent", label: "נציג", options: (data?.agents ?? []).map((a) => [a, a]) },
    { key: "handling", label: "סטטוס טיפול", options: Object.entries(HANDLING_LABELS) },
  ];

  return (
    <div className="space-y-6">
      {!userId && (
        <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
          <StatCard label="סה״כ שיחות" value={data?.stats.total ?? "—"} icon="phone" />
          <StatCard label="נענו על ידי נציג" value={data?.stats.answered ?? "—"} icon="check" tone="blue" />
          <StatCard label="שיחות במענה עצמי" value={data?.stats.self ?? "—"} icon="list" tone="stone" />
          <StatCard label="ממתינות לטיפול" value={data?.stats.pending ?? "—"} icon="hourglass" tone="gold" />
        </div>
      )}

      <div className="card p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {!userId && (
            <label className="block">
              <span className="field-label">חיפוש לפי שם או טלפון</span>
              <input type="search" className="field" value={filters.q} onChange={(e) => set({ q: e.target.value })} />
            </label>
          )}
          <label className="block">
            <span className="field-label">מתאריך</span>
            <input type="date" className="field" value={filters.from} onChange={(e) => set({ from: e.target.value })} />
          </label>
          <label className="block">
            <span className="field-label">עד תאריך</span>
            <input type="date" className="field" value={filters.to} onChange={(e) => set({ to: e.target.value })} />
          </label>
          {selects.map((s) => (
            <label key={s.key} className="block">
              <span className="field-label">{s.label}</span>
              <select className="field" value={filters[s.key]} onChange={(e) => set({ [s.key]: e.target.value })}>
                <option value="">הכל</option>
                {s.options.map(([value, label]) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-stone-500" role="status">{syncError ?? syncText}</p>
          <div className="flex gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => set(EMPTY)}>ניקוי סינון</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={syncing || !data?.sync.configured} onClick={() => void syncNow()}>
              {syncing ? "מסנכרן…" : "סנכרון עכשיו"}
            </button>
            <a className="btn btn-secondary btn-sm" href={`/api/admin/calls/export?${query}`} download>ייצוא ל-CSV</a>
          </div>
        </div>
      </div>

      <div role="tablist" aria-label="סינון מהיר" className="flex gap-1 overflow-x-auto" onKeyDown={(e) => onTablistKeyDown(e, "calls", TAB_IDS, tab, selectTab)}>
        {CALL_TABS.map((t) => (
          <button key={t.id} {...tabProps("calls", t.id, tab === t.id)} type="button" onClick={() => selectTab(t.id)} className={`px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap ${tab === t.id ? "bg-brand-600 text-white" : "bg-cream-100 text-stone-600"}`}>
            {t.label}
          </button>
        ))}
      </div>

      <div {...tabPanelProps("calls", tab)}>
        {error && <Alert tone="error">טעינת השיחות נכשלה. נסו לרענן.</Alert>}
        {!data ? (
          !error && <Loading />
        ) : data.calls.length === 0 ? (
          <EmptyState icon="phone">לא נמצאו שיחות.</EmptyState>
        ) : (
          <>
            {/* מובייל: כרטיס לכל שיחה */}
            <ul className="space-y-3 md:hidden">
              {data.calls.map((c) => (
                <li key={c.id} className="card p-4 space-y-2 text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-stone-900">{callerName(c)}</span>
                    <span className="tabular-nums text-stone-500">{callDateFmt.format(new Date(c.startedAt))}</span>
                  </div>
                  <p className="text-stone-600">
                    {c.callerPhone ? <bdi dir="ltr">{c.callerPhone}</bdi> : "מספר חסוי"} · משך {formatDuration(c.durationSec)}
                    {c.topics.length > 0 && ` · ${c.topics.join(", ")}`}
                  </p>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-wrap gap-1">
                      <span className={`badge ${OUTCOME_CLASSES[c.outcome]}`}>{OUTCOME_LABELS[c.outcome]}</span>
                      <span className={`badge ${HANDLING_CLASSES[c.handling]}`}>{HANDLING_LABELS[c.handling]}</span>
                    </span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(c.id)}>פרטים</button>
                  </div>
                </li>
              ))}
            </ul>
            <div className="card overflow-x-auto hidden md:block">
              <table className="table-base">
                <thead>
                  <tr>
                    {["תאריך ושעה", "מתקשר", "מספר טלפון", "נושא הפנייה", "משך השיחה", "תוצאת השיחה", "סטטוס טיפול", "פעולות"].map((h) => (
                      <th key={h} scope="col">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.calls.map((c) => (
                    <tr key={c.id} className="cursor-pointer" onClick={() => setOpenId(c.id)}>
                      <td className="tabular-nums whitespace-nowrap">{callDateFmt.format(new Date(c.startedAt))}</td>
                      <td>{callerName(c)}</td>
                      <td className="tabular-nums">{c.callerPhone ? <bdi dir="ltr">{c.callerPhone}</bdi> : "מספר חסוי"}</td>
                      <td>{c.topics.join(", ") || "—"}</td>
                      <td className="tabular-nums">{formatDuration(c.durationSec)}</td>
                      <td><span className={`badge ${OUTCOME_CLASSES[c.outcome]}`}>{OUTCOME_LABELS[c.outcome]}</span></td>
                      <td><span className={`badge ${HANDLING_CLASSES[c.handling]}`}>{HANDLING_LABELS[c.handling]}</span></td>
                      <td>
                        <button type="button" className="btn btn-ghost btn-sm" aria-label={`פרטי השיחה של ${callerName(c)}`} onClick={(e) => { e.stopPropagation(); setOpenId(c.id); }}>
                          <Icon name="eye" className="w-4 h-4" />
                          פרטים
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} />
          </>
        )}
      </div>

      {openId && <CallDialog id={openId} onClose={() => setOpenId(null)} onChanged={reload} />}
    </div>
  );
}
