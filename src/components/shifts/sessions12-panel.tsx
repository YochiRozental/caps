"use client";

import { useState } from "react";
import { PaymentLink } from "@/components/shifts/payment-link";
import { ToneBadge } from "@/components/shifts/bits";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import { CHARGE_STATUS_TEXT, dateLabel } from "@/lib/shifts/labels";
import type { Sessions12View } from "@/lib/shifts/sessions12";

/**
 * תצוגת מודל 12 המפגשים (ללקוח ולמנהל): סך/נוצלו/נותרו, מועדים קרובים, מועדים שנדחו עקב חג, מועד סיום מעודכן, ובמשמרות מהסדר קודם גם
 * מצב קבוצות התשלום. במצב מנהל (admin) נוספות פעולות: נוכחות, ביטול ע"י הקפסולה, מפגש חלופי וחידוש. כל הפעולות
 * נאכפות ומתועדות בשרת; כאן רק אישור מפורש ומניעת לחיצה כפולה.
 */
export function Sessions12Panel({ sessions, admin, shiftId, onChanged, tell, showPayments, canRenew }: { sessions: Sessions12View; admin?: boolean; shiftId?: string; onChanged?: () => void; tell?: (tone: "success" | "error", text: string) => void; showPayments?: boolean; canRenew?: boolean }) {
  const { busy, run } = useSingleFlight();
  const [note, setNote] = useState("");
  const [replacement, setReplacement] = useState<{ occurrenceId: string; roomKey: string; date: string; from: string; to: string } | null>(null);
  const [renewConfirm, setRenewConfirm] = useState(false);
  const [renewalUrl, setRenewalUrl] = useState<string | null>(null);
  const [renewKey] = useState(() => globalThis.crypto.randomUUID().replace(/-/g, ""));

  async function act(url: string, body: unknown, success: string) {
    await run(async () => {
      const res = await api<Record<string, unknown>>(url, { body });
      if (res.ok) {
        tell?.("success", success);
        onChanged?.();
      } else tell?.("error", res.data.error ?? "הפעולה נכשלה");
    });
  }
  const session = (id: string) => `/api/admin/shifts/occurrences/${id}/session`;

  async function renew() {
    await run(async () => {
      const res = await api<{ checkoutUrl?: string }>(`/api/admin/shifts/${shiftId}/renew`, { body: { confirm: true, clientKey: renewKey } });
      if (!res.ok) return tell?.("error", res.data.error ?? "הפעולה נכשלה");
      setRenewalUrl(res.data.checkoutUrl ?? null);
      tell?.("success", "נוצרה תקופה חדשה הממתינה לתשלום");
      onChanged?.();
    });
  }

  return (
    <div className="space-y-3 text-sm" data-testid="sessions12-panel">
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="card p-2"><p className="text-xs text-stone-500">סך מפגשים</p><p className="font-display text-xl font-bold">{sessions.total}</p></div>
        <div className="card p-2"><p className="text-xs text-stone-500">נוצלו</p><p className="font-display text-xl font-bold">{sessions.used}</p></div>
        <div className="card p-2"><p className="text-xs text-stone-500">נותרו</p><p className="font-display text-xl font-bold">{sessions.remaining}</p></div>
      </div>
      <p>מועד סיום: <strong>{dateLabel(sessions.endDate)}</strong>{sessions.replacementsOwed ? ` · ${sessions.replacementsOwed} מפגשים חלופיים לתיאום` : ""}</p>
      {/* קבוצות תשלום קיימות רק במשמרות מהסדר התשלומים הקודם */}
      {showPayments && (
        <ul className="divide-y divide-cream-100">
          {sessions.groups.map((g) => {
            const st = CHARGE_STATUS_TEXT[g.status] ?? { label: g.status, tone: "neutral" as const };
            return (
              <li key={g.key} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                <span>תשלום {g.index} · מפגשים {g.sessionDates.map((d) => dateLabel(d)).join(", ") || "—"}</span>
                <span className="flex items-center gap-2">{shekel(g.amountAgorot)}<ToneBadge tone={st.tone}>{st.label}</ToneBadge></span>
              </li>
            );
          })}
        </ul>
      )}
      {sessions.postponed.length > 0 && <p className="text-xs text-stone-600">נדחו עקב חג (לא נספרו, המשמרת הוארכה): {sessions.postponed.map((p) => dateLabel(p.date)).join(", ")}</p>}
      {sessions.upcoming.length > 0 && (
        <details>
          <summary className="cursor-pointer font-semibold">מפגשים קרובים</summary>
          <ul className="mt-1 text-xs divide-y divide-cream-100">
            {sessions.upcoming.map((u) => (
              <li key={u.occurrenceId} className="py-1 flex flex-wrap justify-between gap-2">
                <span>מפגש {u.number ?? "—"} · {dateLabel(u.date)}{u.kind === "REPLACEMENT" ? " · חלופי" : ""}</span>
                {admin && (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy || note.trim().length < 3} title="דורש סיבה בשדה ההערה" onClick={() => act(session(u.occurrenceId), { action: "capsule-cancel", reason: note }, "המפגש בוטל ע\"י הקפסולה; יש לתאם מפגש חלופי")}>
                    ביטול ע״י הקפסולה
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {admin && (
        <div className="space-y-3 border-t border-cream-200 pt-3">
          <div>
            <label className="field-label" htmlFor="s12-note">סיבה / הערה (חובה לביטול ע״י הקפסולה ולחריג היעדרות)</label>
            <input id="s12-note" className="field" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          {sessions.past.length > 0 && (
            <details>
              <summary className="cursor-pointer font-semibold">תיעוד נוכחות</summary>
              <ul className="mt-1 text-xs divide-y divide-cream-100">
                {sessions.past.map((p) => (
                  <li key={p.occurrenceId} className="py-1 flex flex-wrap items-center justify-between gap-2">
                    <span>מפגש {p.number} · {dateLabel(p.date)}{p.attendance ? ` · ${{ ATTENDED: "הגיע", ABSENT: "היעדרות (נוצל)", ABSENT_EXCUSED: "היעדרות מוצדקת" }[p.attendance] ?? p.attendance}` : ""}</span>
                    <span className="flex gap-1">
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(session(p.occurrenceId), { action: "attendance", attendance: "ATTENDED" }, "נוכחות תועדה")}>הגיע</button>
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(session(p.occurrenceId), { action: "attendance", attendance: "ABSENT" }, "היעדרות תועדה (המפגש נחשב כמנוצל)")}>היעדרות</button>
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy || note.trim().length < 3} onClick={() => act(session(p.occurrenceId), { action: "attendance", attendance: "ABSENT_EXCUSED", note }, "חריג אושר: המפגש אינו נחשב ויש לתאם מפגש חלופי")}>חריג (לא נחשב)</button>
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {sessions.owed.length > 0 && (
            <div>
              <p className="font-semibold">מפגשים חלופיים לתיאום</p>
              <ul className="text-xs divide-y divide-cream-100">
                {sessions.owed.map((o) => (
                  <li key={o.occurrenceId} className="py-1 flex flex-wrap items-center justify-between gap-2">
                    <span>במקום {dateLabel(o.date)}{o.note ? ` · ${o.note}` : ""}</span>
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => setReplacement({ occurrenceId: o.occurrenceId, roomKey: "ROOM3", date: "", from: "09:00", to: "13:00" })}>תיאום מפגש חלופי</button>
                  </li>
                ))}
              </ul>
              {replacement && (
                <div className="card p-3 mt-2 grid grid-cols-2 gap-2">
                  <select aria-label="חדר" className="field" value={replacement.roomKey} onChange={(e) => setReplacement({ ...replacement, roomKey: e.target.value })}>
                    {[["ROOM1", "קפסולה 1"], ["ROOM2", "קפסולה 2"], ["ROOM3", "קפסולה 3"], ["ROOM4", "קפסולה 4"], ["ROOM1_2", "קפסולה 1+2"], ["WORKSHOP", "חדר סדנאות"]].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                  </select>
                  <input aria-label="תאריך" type="date" className="field" value={replacement.date} onChange={(e) => setReplacement({ ...replacement, date: e.target.value })} />
                  <input aria-label="משעה" type="time" className="field" value={replacement.from} onChange={(e) => setReplacement({ ...replacement, from: e.target.value })} />
                  <input aria-label="עד שעה" type="time" className="field" value={replacement.to} onChange={(e) => setReplacement({ ...replacement, to: e.target.value })} />
                  <button
                    type="button"
                    className="btn btn-primary col-span-2"
                    disabled={busy || !replacement.date}
                    onClick={() => {
                      // שעון ירושלים: חורף +02:00 / קיץ +03:00. השרת מוודא זמינות ושעות פעילות
                      const offset = new Date(`${replacement.date}T12:00:00Z`).toLocaleString("en-US", { timeZone: "Asia/Jerusalem", timeZoneName: "shortOffset" }).match(/GMT([+-]\d+)/)?.[1] ?? "+2";
                      const tz = `${offset.startsWith("-") ? "-" : "+"}${String(Math.abs(Number(offset))).padStart(2, "0")}:00`;
                      void act(session(replacement.occurrenceId), { action: "replacement", roomKey: replacement.roomKey, startTime: new Date(`${replacement.date}T${replacement.from}:00${tz}`).toISOString(), endTime: new Date(`${replacement.date}T${replacement.to}:00${tz}`).toISOString() }, "המפגש החלופי תואם").then(() => setReplacement(null));
                    }}
                  >
                    שמירת מפגש חלופי (בבדיקת זמינות)
                  </button>
                </div>
              )}
            </div>
          )}
          {shiftId && canRenew && (
            <div className="space-y-2">
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={renewConfirm} onChange={(e) => setRenewConfirm(e.target.checked)} />
                <span>חידוש לתקופה נוספת של 12 מפגשים, מהשבוע שאחרי הסיום, במחיר הנוכחי, בעסקה אחת ב-Grow (באישור הלקוח)</span>
              </label>
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !renewConfirm} onClick={renew}>
                חידוש ויצירת קישור תשלום
              </button>
              {renewalUrl && <PaymentLink url={renewalUrl} />}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
