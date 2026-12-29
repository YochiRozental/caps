"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Alert, Icon, Loading } from "@/components/ui";
import { useDialogFocus } from "@/components/a11y/use-dialog-focus";
import { ATTEMPT_LABELS, EVENT_LABELS, HANDLING_LABELS, OUTCOME_LABELS, callsChangedEvent, formatDuration, type Handling } from "@/lib/calls/labels";
import { callDateFmt, callerName, type CallRow } from "./shared";

type Detail = CallRow & {
  dialedNumber: string | null;
  endedAt: string | null;
  waitSec: number | null;
  talkSec: number | null;
  agentName: string | null;
  agentPhone: string | null;
  recordingRef: string | null;
  provider: string;
  providerCallId: string;
  direction: "INBOUND" | "OUTBOUND";
  handledByName: string | null;
  handledAt: string | null;
  events: { id: string; type: string; source: string; occurredAt: string; data: { extension?: string; topic?: string; agentName?: string; agentPhone?: string; result?: string; recordingRef?: string; nameRecordingRef?: string; callbackPhone?: string } | null }[];
  notes: { id: string; authorName: string; text: string | null; fromStatus: Handling | null; toStatus: Handling | null; createdAt: string }[];
};

const timeFmt = new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", second: "2-digit" });

function Player({ label, src }: { label: string; src: string }) {
  return (
    <div>
      <p className="text-xs font-semibold text-bronze-700">{label}</p>
      <audio controls preload="none" aria-label={label} className="w-full" src={src} />
    </div>
  );
}

export function CallDialog({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, { onClose });
  const [call, setCall] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      fetch(`/api/admin/calls/${id}`).then(async (res) => {
        if (!res.ok) return setError("לא ניתן לטעון את פרטי השיחה");
        setCall(await res.json());
      }),
    [id],
  );
  useEffect(() => {
    void load();
  }, [load]);

  async function send(path: string, method: "PATCH" | "POST", body: object) {
    setBusy(true);
    setError(null);
    const res = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    setBusy(false);
    if (!res.ok) {
      setError((await res.json().catch(() => null))?.error ?? "השמירה נכשלה");
      return false;
    }
    await load();
    onChanged();
    window.dispatchEvent(new Event(callsChangedEvent));
    return true;
  }

  const messages = call?.events.filter((e) => e.type === "VOICEMAIL" && e.data?.recordingRef) ?? [];
  const callback = messages.at(-1)?.data?.callbackPhone;

  const fields: [string, React.ReactNode][] = call
    ? [
        ["מתקשר", callerName(call)],
        ["מספר מתקשר", call.callerPhone ? <bdi dir="ltr">{call.callerPhone}</bdi> : "מספר חסוי"],
        ...(callback ? [["מספר לחזרה", <bdi key="callback" dir="ltr">{callback}</bdi>] as [string, React.ReactNode]] : []),
        ["המספר שחויג", call.dialedNumber ? <bdi dir="ltr">{call.dialedNumber}</bdi> : "—"],
        ["כיוון", call.direction === "INBOUND" ? "נכנסת" : "יוצאת"],
        ["התחלה", callDateFmt.format(new Date(call.startedAt))],
        ["סיום", call.endedAt ? callDateFmt.format(new Date(call.endedAt)) : "—"],
        ["משך כולל", formatDuration(call.durationSec)],
        ["זמן המתנה לנציג", formatDuration(call.waitSec)],
        ["משך השיחה עם הנציג", formatDuration(call.talkSec)],
        ["הנציג שענה", [...new Set([call.agentName, call.agentPhone].filter(Boolean))].join(" · ") || "—"],
        ["נושא הפנייה", call.topics.join(", ") || "—"],
        ["תוצאת השיחה", OUTCOME_LABELS[call.outcome]],
        ["טופל ע״י", call.handledByName && call.handledAt ? `${call.handledByName}, ${callDateFmt.format(new Date(call.handledAt))}` : "—"],
        ["מזהה שיחה", <bdi key="id" dir="ltr" className="break-all">{call.providerCallId}</bdi>],
      ]
    : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-stone-900/40" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="call-dialog-title" className="card w-full max-w-2xl p-5 sm:p-6 space-y-6 max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <h2 id="call-dialog-title" className="font-display text-xl font-bold text-stone-900">פרטי שיחה</h2>
          <button type="button" className="btn btn-ghost p-2!" aria-label="סגירה" onClick={onClose}>
            <Icon name="x" className="w-5 h-5" />
          </button>
        </div>
        {error && <Alert tone="error">{error}</Alert>}
        {!call ? (
          !error && <Loading />
        ) : (
          <>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              {fields.map(([label, value]) => (
                <div key={label}>
                  <dt className="text-xs font-semibold text-bronze-700">{label}</dt>
                  <dd className="text-stone-800">{value}</dd>
                </div>
              ))}
            </dl>
            {call.user && (
              <Link href={`/admin/users/${call.user.id}`} className="btn btn-secondary btn-sm">
                כרטיס הלקוח
              </Link>
            )}

            <section className="space-y-2">
              <h3 className="font-display font-bold text-stone-900">מסלול השיחה</h3>
              <ol className="space-y-1.5 text-sm">
                {call.events.map((e) => (
                  <li key={e.id} className="flex gap-3">
                    <span className="tabular-nums text-stone-500 shrink-0">{timeFmt.format(new Date(e.occurredAt))}</span>
                    <span>
                      {EVENT_LABELS[e.type] ?? e.type}
                      {[e.data?.extension && `שלוחה ${e.data.extension}`, e.data?.topic, e.data?.agentName, e.data?.agentPhone, e.data?.result && ATTEMPT_LABELS[e.data.result]]
                        .filter(Boolean)
                        .map((part) => ` · ${part}`)
                        .join("")}
                    </span>
                  </li>
                ))}
              </ol>
            </section>

            <section className="space-y-1">
              <h3 className="font-display font-bold text-stone-900">{messages.length ? "הודעה קולית" : "הקלטה"}</h3>
              {messages.length ? (
                messages.map((m) => (
                  <div key={m.id} className="space-y-2">
                    {m.data!.nameRecordingRef && <Player label="הקלטת השם" src={`/api/admin/calls/${id}/recording?event=${m.id}&part=name`} />}
                    <Player label="הקלטת ההודעה" src={`/api/admin/calls/${id}/recording?event=${m.id}`} />
                  </div>
                ))
              ) : call.recordingRef ? (
                <audio controls preload="none" className="w-full" src={`/api/admin/calls/${id}/recording`} />
              ) : (
                <p className="text-sm text-stone-500">אין הקלטה זמינה לשיחה זו.</p>
              )}
            </section>

            <section className="space-y-3">
              <label className="block">
                <span className="field-label">סטטוס טיפול</span>
                <select className="field" value={call.handling} disabled={busy} onChange={(e) => void send(`/api/admin/calls/${id}`, "PATCH", { handling: e.target.value })}>
                  {Object.entries(HANDLING_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
              <h3 className="font-display font-bold text-stone-900">היסטוריית טיפול והערות</h3>
              {call.notes.length === 0 ? (
                <p className="text-sm text-stone-500">עדיין אין הערות.</p>
              ) : (
                <ul className="space-y-2">
                  {call.notes.map((n) => (
                    <li key={n.id} className="rounded-xl bg-cream-50 border border-cream-200 px-3 py-2 text-sm">
                      <p className="text-xs text-stone-500">{n.authorName} · {callDateFmt.format(new Date(n.createdAt))}</p>
                      <p className="whitespace-pre-wrap break-words">
                        {n.text ?? `הסטטוס שונה מ״${HANDLING_LABELS[n.fromStatus!]}״ ל״${HANDLING_LABELS[n.toStatus!]}״`}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="space-y-2"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (await send(`/api/admin/calls/${id}/notes`, "POST", { text: note })) setNote("");
                }}
              >
                <label className="block">
                  <span className="field-label">הערה פנימית</span>
                  <textarea className="field" rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
                </label>
                <button className="btn btn-primary btn-sm" disabled={busy || !note.trim()}>הוספת הערה</button>
              </form>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
