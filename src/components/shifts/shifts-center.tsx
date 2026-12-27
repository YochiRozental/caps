"use client";

import { Sessions12Panel } from "@/components/shifts/sessions12-panel";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, EmptyState, Loading, SectionTitle } from "@/components/ui";
import { Dialog, ToneBadge, jerusalemTime } from "@/components/shifts/bits";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import { paymentAttemptError, renderMessage } from "@/lib/booking-messages";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { todayIsoDate } from "@/lib/slots";
import { ShiftPriceTable } from "@/components/shifts/price-table";
import { windowLabelOf, type ShiftWindowDef } from "@/lib/shifts/windows";
import {
  CHARGE_STATUS_TEXT,
  REQUEST_KIND_TEXT,
  REQUEST_STATUS_TEXT,
  SHIFT_STATUS_TEXT,
  WEEKDAY_NAMES,
  dateLabel,
  minutesLabel,
  MAKEUP_STATE_TEXT,
  monthLabel,
  suspensionText,
  windowLabel,
} from "@/lib/shifts/labels";
import type { MyShiftsView, ShiftView } from "@/lib/shifts/views";
import { NewShiftPurchase, OpenShiftPurchase, ShiftPurchaseReturn, type OnlinePurchaseInfo } from "@/components/shifts/purchase-panel";
import { parseReturnPaymentId, SHIFT_PURCHASE_START_PATH } from "@/lib/payments/embedded-checkout";

type MyShiftsData = MyShiftsView & { onlinePurchase?: OnlinePurchaseInfo };

export function ShiftsCenter({ windows }: { windows: ShiftWindowDef[] }) {
  const [data, setData] = useState<MyShiftsData | null>(null);
  /** חזרה מדף התשלום של Grow (?purchase=<paymentId>): הסטטוס מוצג לפי אימות השרת בלבד */
  const [returnId, setReturnId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await api<MyShiftsData>("/api/shifts");
    if (res.ok) setData(res.data as MyShiftsData);
    else setError(res.data.error ?? "שגיאה בטעינת המשמרות");
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת המשמרות מהשרת בעת פתיחת העמוד
    load();
    // קריאת פרמטר החזרה מהכתובת (קיים רק בדפדפן)
    setReturnId(parseReturnPaymentId(new URLSearchParams(window.location.search).get("purchase")));
  }, [load]);

  const dismissReturn = useCallback(() => {
    setReturnId(null);
    window.history.replaceState(null, "", SHIFT_PURCHASE_START_PATH);
    void load();
  }, [load]);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!data) return <Loading />;

  return (
    <div className="space-y-8">
      {notice && <Alert tone="success">{notice}</Alert>}
      {returnId && <ShiftPurchaseReturn paymentId={returnId} onActivated={() => void load()} onDismiss={dismissReturn} />}
      {data.onlinePurchase?.available && !returnId && <OpenShiftPurchase onChanged={() => void load()} />}

      <section className="space-y-4">
        <SectionTitle hint="שינוי או ביטול של משמרת מחייבים אישור מנהל">המשמרות שלי</SectionTitle>
        {data.shifts.length === 0 ? (
          <EmptyState icon="calendar">אין לכם משמרות.</EmptyState>
        ) : (
          <ul className="space-y-4">
            {data.shifts.map((s) => (
              <ShiftCard key={s.id} shift={s} windows={windows} onChanged={load} onNotice={setNotice} onlineAvailable={!!data.onlinePurchase?.available} />
            ))}
          </ul>
        )}
      </section>

      <ShiftPriceTable windows={windows} />

      {data.eligible && data.onlinePurchase?.available && <NewShiftPurchase windows={windows} info={data.onlinePurchase} />}

      {!(data.eligible && data.onlinePurchase?.available) && (
      <section className="space-y-4">
        <SectionTitle hint="משמרת: 12 מפגשים שבועיים באותו חדר, יום ושעה">משמרת חדשה</SectionTitle>
        {!data.eligible ? (
          <p className="card p-5 text-sm text-stone-600" data-testid="not-eligible">
            משמרות זמינות ללקוחות שחשבונם אושר. לשאלות אפשר לפנות אלינו.
          </p>
        ) : (
          <p className="card p-5 text-sm text-stone-600" data-testid="new-shift-contact">
            רכישת משמרת באתר אינה זמינה כרגע. לקביעת משמרת פנו אלינו. התשלום מתבצע בעסקה אחת ב-Grow על מלוא הסכום.
          </p>
        )}
      </section>
      )}
    </div>
  );
}

// ───────────────────────────── כרטיס משמרת ─────────────────────────────

function ShiftCard({ shift, windows, onChanged, onNotice, onlineAvailable }: { shift: ShiftView; windows: ShiftWindowDef[]; onChanged: () => void; onNotice: (m: string) => void; onlineAvailable: boolean }) {
  const [dialog, setDialog] = useState<"CHANGE" | "CANCEL" | null>(null);
  const [renewError, setRenewError] = useState<string | null>(null);
  const renewKey = useRef<string | null>(null);
  const { busy: renewing, run: runRenew } = useSingleFlight();
  const canRenew = onlineAvailable && shift.onlinePurchase && (shift.status === "ACTIVE" || shift.status === "ENDED");

  async function renew() {
    await runRenew(async () => {
      setRenewError(null);
      const quote = await api<{ totalAgorot: number }>(`/api/shifts/${shift.id}/renew`);
      if (!quote.ok) return setRenewError(quote.data.error ?? renderMessage("GENERIC_ERROR"));
      const { totalAgorot } = quote.data as { totalAgorot: number };
      if (!window.confirm(`לחדש את המשמרת ל-12 מפגשים נוספים באותו חדר, יום ושעה, במחיר ${shekel(totalAgorot)}? תועברו לדף התשלום.`)) return;
      if (!renewKey.current) renewKey.current = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      const res = await api<{ checkoutUrl?: string }>(`/api/shifts/${shift.id}/renew`, { body: { confirm: true, clientKey: renewKey.current, expectedAmountAgorot: totalAgorot } });
      if (!res.ok) return setRenewError(paymentAttemptError(res));
      if (res.data.checkoutUrl) window.location.assign(res.data.checkoutUrl);
      else setRenewError(renderMessage("PAYMENT_ERROR_UNKNOWN"));
    });
  }
  const st = SHIFT_STATUS_TEXT[shift.status] ?? { label: shift.status, tone: "neutral" as const };
  const canRequest = (shift.status === "ACTIVE" || shift.status === "SUSPENDED") && !shift.openRequest;
  const latest = shift.requests[0];

  return (
    <li className="card p-5 sm:p-6 space-y-4" data-testid="shift-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-display text-lg font-bold text-stone-900">
            {shift.room.name} · יום {WEEKDAY_NAMES[shift.weekday]} · {windowLabel(shift.windowId)}
          </p>
          <p className="text-sm text-stone-500 mt-1">
            {dateLabel(shift.startDate)} עד {dateLabel(shift.endDate)} ·{" "}
            {shift.sessions
              ? `${shekel(shift.monthlyPriceAgorot)} לכל 4 מפגשים, ${shekel(shift.totalAgorot)} ל-12 מפגשים (כולל מע"מ)`
              : shift.monthlyPriceAgorot > 0
              ? `${shekel(shift.totalAgorot)} לתקופה כולה (כולל מע"מ)`
              : `${shekel(shift.occurrencePriceAgorot)} למופע`}
          </p>
          {shift.onlinePurchase ? (
            <p className="text-xs text-stone-500 mt-1" data-testid="online-paid-note">
              {shift.status === "PENDING" ? "ממתינה לתשלום בעסקה אחת (תשלום אחד, ובסכומים גבוהים אפשר לפרוס לתשלומים)." : "שולמה בעסקה אחת. אין תשלומים נוספים."}
            </p>
          ) : (
            <p className="text-xs text-stone-500 mt-1">משמרת מהסדר תשלומים קודם.</p>
          )}
        </div>
        <ToneBadge tone={st.tone}>{st.label}</ToneBadge>
      </div>

      {shift.status === "SUSPENDED" && (
        <Alert tone="error">
          המשמרת מושעית: {suspensionText(shift.suspensionReason)}. המשמרת שלכם נשמרת, אך אין אפשרות להשתמש במשמרת עד החלטת מנהל.
        </Alert>
      )}
      {shift.status === "PENDING" && !shift.onlinePurchase && <p className="text-sm text-bronze-700">התשלום הראשון ממתין לאישור ההנהלה. המשמרת שמורה עד לאישור.</p>}
      {shift.makeups.length > 0 && (
        <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-3 text-sm space-y-2" data-testid="makeups">
          <p className="font-semibold text-stone-800">
            שעות חלופיות (הקליניקה נסגרה ביוזמת ההנהלה)
            {shift.makeupMinutesRemaining > 0 && <> · יתרה: <strong>{minutesLabel(shift.makeupMinutesRemaining)}</strong></>}
          </p>
          <ul className="space-y-1 text-stone-600">
            {shift.makeups.map((m) => (
              <li key={m.occurrenceId}>
                {dateLabel(m.date)}: מגיעות {minutesLabel(m.minutesTotal)}
                {m.state === "OPEN" && m.minutesRemaining < m.minutesTotal && <> · נותרו {minutesLabel(m.minutesRemaining)}</>}
                {m.expiresAt && m.state === "OPEN" && <> · בתוקף עד {dateLabel(m.expiresAt.slice(0, 10))}</>}
                {" "}<span className="text-xs text-stone-500">({MAKEUP_STATE_TEXT[m.state] ?? m.state})</span>
              </li>
            ))}
          </ul>
          {shift.makeupOwed > 0 && (
            <p className="text-stone-600">
              את השעות אפשר לממש בהזמנת חדר ב&quot;יתרת שעות&quot; (אישור מהיתרה), או בתיאום עם ההנהלה. ללא שינוי במחיר.
            </p>
          )}
        </div>
      )}

      {shift.sessions && <Sessions12Panel sessions={shift.sessions} showPayments={!shift.onlinePurchase} />}

      <details>
        <summary className="cursor-pointer text-sm font-semibold text-stone-700">
          מופעים ({shift.counts.scheduled} מתוזמנים{shift.counts.skipped ? `, ${shift.counts.skipped} דולגו` : ""}{shift.counts.cancelled ? `, ${shift.counts.cancelled} בוטלו` : ""})
        </summary>
        {shift.upcoming.length > 0 ? (
          <ul className="mt-2 text-sm text-stone-600 space-y-1">
            {shift.upcoming.map((o) => (
              <li key={o.date} className="tabular-nums">
                {dateLabel(o.date)} · <span dir="ltr">{jerusalemTime(o.startTime)}–{jerusalemTime(o.endTime)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-stone-500">אין מופעים עתידיים.</p>
        )}
      </details>

      {!shift.onlinePurchase && shift.charges.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold text-stone-700">תשלומים מהסדר קודם ({shift.charges.length})</summary>
          <ul className="mt-2 divide-y divide-cream-100 text-sm">
            {shift.charges.map((c) => {
              const cs = CHARGE_STATUS_TEXT[c.status] ?? { label: c.status, tone: "neutral" as const };
              return (
                <li key={c.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    {c.dueDate ? dateLabel(c.dueDate) : monthLabel(c.month)} · <strong className="tabular-nums">{shekel(c.amountAgorot)}</strong>
                    {c.refundedAgorot > 0 && <span className="text-brand-700"> (הוחזרו {shekel(c.refundedAgorot)})</span>}
                    {c.manual && <span className="block text-xs text-stone-500">התקבל ב-{dateLabel(c.manual.paidOn)}</span>}
                  </span>
                  <ToneBadge tone={cs.tone}>{cs.label}</ToneBadge>
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {latest && (
        <p className="text-sm rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-3" data-testid="request-status">
          בקשת {REQUEST_KIND_TEXT[latest.kind]}:{" "}
          <ToneBadge tone={REQUEST_STATUS_TEXT[latest.status].tone}>{REQUEST_STATUS_TEXT[latest.status].label}</ToneBadge>
          {latest.status === "PENDING" && " המשמרת נשארת כפי שהיא עד שמנהל יחליט."}
          {latest.decisionNote && <span className="block mt-1 text-stone-500">הערת מנהל: {latest.decisionNote}</span>}
          {latest.status === "APPROVED" && latest.appliedFrom && <span className="block mt-1 text-stone-500">בתוקף מ-{dateLabel(latest.appliedFrom)}</span>}
        </p>
      )}

      {renewError && <Alert variant="soft" tone="error">{renewError}</Alert>}
      {canRenew && (
        <div>
          <button type="button" className="btn btn-primary btn-sm" disabled={renewing} onClick={renew} data-testid="renew-shift">
            חידוש המשמרת ל-12 מפגשים נוספים
          </button>
        </div>
      )}

      {canRequest && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDialog("CHANGE")}>
            פנייה למנהל: שינוי
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDialog("CANCEL")}>
            פנייה למנהל: ביטול
          </button>
        </div>
      )}

      {dialog && (
        <RequestDialog
          shift={shift}
          windows={windows}
          kind={dialog}
          onClose={() => setDialog(null)}
          onSent={() => {
            setDialog(null);
            onNotice("הפנייה נשלחה וממתינה להחלטת מנהל. המשמרת נשארת ללא שינוי עד אז.");
            onChanged();
          }}
        />
      )}
    </li>
  );
}

function RequestDialog({ shift, windows, kind, onClose, onSent }: { shift: ShiftView; windows: ShiftWindowDef[]; kind: "CHANGE" | "CANCEL"; onClose: () => void; onSent: () => void }) {
  const [reason, setReason] = useState("");
  const [roomKey, setRoomKey] = useState("");
  const [weekday, setWeekday] = useState("");
  const [windowId, setWindowId] = useState("");
  const [from, setFrom] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();

  async function submit() {
    await run(async () => {
      setError(null);
      const body = {
        kind,
        reason,
        requestedFrom: from || undefined,
        proposed:
          kind === "CHANGE"
            ? { roomKey: roomKey || undefined, weekday: weekday === "" ? undefined : Number(weekday), windowId: windowId || undefined }
            : undefined,
      };
      const res = await api(`/api/shifts/${shift.id}/requests`, { body });
      if (res.ok) onSent();
      else setError(res.data.error ?? "לא ניתן לשלוח את הבקשה");
    });
  }

  return (
    <Dialog title={kind === "CANCEL" ? "פנייה למנהל: ביטול משמרת" : "פנייה למנהל: שינוי משמרת"} labelId={`req-${shift.id}`} onClose={onClose}>
      <p className="text-sm text-stone-600">
        המשמרת היא התחייבות ל-12 מפגשים, ולכן שינוי או ביטול אפשריים רק באישור מנהל. הפנייה <strong>אינה משנה דבר ואינה מבצעת החזר אוטומטי</strong>:
        היא תיבדק על ידי מנהל, ועד להחלטתו המשמרת והתשלום נשארים כפי שהם. היעדרות ממפגש אינה מזכה בהחזר או בזיכוי.
      </p>
      {kind === "CHANGE" && (
        <div className="grid sm:grid-cols-3 gap-3">
          <div>
            <label className="field-label" htmlFor="rq-room">חדר</label>
            <select id="rq-room" className="field" value={roomKey} onChange={(e) => setRoomKey(e.target.value)}>
              <option value="">ללא שינוי</option>
              {ROOM_KEYS.map((k) => (
                <option key={k} value={k}>{ROOM_LABELS[k]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="rq-day">יום</label>
            <select id="rq-day" className="field" value={weekday} onChange={(e) => setWeekday(e.target.value)}>
              <option value="">ללא שינוי</option>
              {WEEKDAY_NAMES.map((n, i) => (
                <option key={n} value={i}>{n}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="rq-win">שעות המשמרת</label>
            <select id="rq-win" className="field" value={windowId} onChange={(e) => setWindowId(e.target.value)}>
              <option value="">ללא שינוי</option>
              {windows.filter((w) => w.active).map((w) => (
                <option key={w.id} value={w.id}>{windowLabelOf(w)}</option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div>
        <label className="field-label" htmlFor="rq-from">
          החל מתאריך <span className="font-normal text-stone-400">(לא חובה)</span>
        </label>
        <input id="rq-from" type="date" className="field" value={from} min={todayIsoDate()} onChange={(e) => setFrom(e.target.value)} />
      </div>
      <div>
        <label className="field-label" htmlFor="rq-reason">
          סיבה <span className="font-normal text-stone-400">(לא חובה)</span>
        </label>
        <textarea id="rq-reason" className="field" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>חזרה</button>
        <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
          {busy ? "שולח..." : "שליחת פנייה"}
        </button>
      </div>
    </Dialog>
  );
}

