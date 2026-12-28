"use client";

import { installmentsText } from "@/lib/payments/installments";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Alert, SectionTitle } from "@/components/ui";
import { EntryCodePanel, type EntryCodeOrder } from "@/components/entry-code-panel";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import { RETURN_DEGRADED_POLL_MS, RETURN_POLL_MS, resolvePurchaseOutcome, returnPanelState, type ReturnPanelState } from "@/lib/payments/embedded-checkout";
import { VERIFY_UNAVAILABLE_CODE } from "@/lib/payments/verify-errors";
import { paymentAttemptError, renderMessage } from "@/lib/booking-messages";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { todayIsoDate } from "@/lib/slots";
import { dateLabel } from "@/lib/shifts/labels";
import { maxStartDate } from "@/lib/shifts/calendar";
import { windowLabelOf, type ShiftWindowDef } from "@/lib/shifts/windows";

/**
 * רכישה עצמאית של משמרת (12 מפגשים) בעסקה אחת: המחיר הכולל והפריסה לעד 3 תשלומים בכרטיס אשראי נקבעים ומוצגים מהשרת. הלקוח עובר
 * לדף התשלום של Grow באותה לשונית וחוזר אליו; הצלחה מוצגת רק כשהשרת אימת מול Grow והפעיל את המשמרת. אין חיובים חודשיים באתר.
 */

export interface OnlinePurchaseInfo {
  available: boolean;
  sessions: number;
}

interface Quote {
  totalAgorot: number;
  sessions: number;
  maxPayments: number;
  startDate: string;
  endDate: string;
  dates: string[];
  postponed: { date: string; reason: string }[];
  conflicts: { date: string; reason: string }[];
}

function newClientKey(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ───────────────────────────── חזרה מ-Grow ─────────────────────────────

export function ShiftPurchaseReturn({ paymentId, onActivated, onDismiss }: { paymentId: string; onActivated: () => void; onDismiss: () => void }) {
  const [state, setState] = useState<ReturnPanelState>("verifying");
  const [unavailable, setUnavailable] = useState(false);
  const [round, setRound] = useState(0);
  const cb = useRef({ onActivated });
  const entryOrder = useMemo<EntryCodeOrder>(() => ({ kind: "SHIFT", paymentId }), [paymentId]);
  useEffect(() => {
    cb.current = { onActivated };
  });

  useEffect(() => {
    let stopped = false;
    let timer: number | undefined;
    const startedAt = Date.now();
    const check = async () => {
      const res = await api<{ outcome?: string; purpose?: string }>(`/api/payments/${paymentId}`);
      if (stopped) return;
      let degraded = false;
      let resolution: ReturnType<typeof resolvePurchaseOutcome> = "pending";
      if (res.status === 503 && res.data.code === VERIFY_UNAVAILABLE_CODE) degraded = true;
      else if (res.status === 404 || res.status === 401 || res.status === 403 || (res.ok && res.data.purpose !== "SHIFT_PURCHASE")) {
        setState("not-found");
        return;
      } else if (res.ok) resolution = resolvePurchaseOutcome(res.data.outcome);
      setUnavailable(degraded);
      const next = returnPanelState(resolution, Date.now() - startedAt);
      setState(next);
      if (next === "activated") {
        cb.current.onActivated();
        return;
      }
      if (next === "verifying") timer = window.setTimeout(() => void check(), degraded ? RETURN_DEGRADED_POLL_MS : RETURN_POLL_MS);
    };
    void check();
    return () => {
      stopped = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [paymentId, round]);

  return (
    <section className="card p-6 text-center space-y-3" role="status" aria-live="polite" data-testid="shift-purchase-return" data-state={state}>
      {state === "verifying" && (
        <>
          <span className="mx-auto w-10 h-10 rounded-full border-2 border-brand-200 border-t-brand-600 animate-spin block" aria-hidden="true" />
          <h2 className="font-display text-xl font-bold text-stone-900">אנחנו מאמתים את התשלום שלך</h2>
          <p className="text-sm text-stone-600">המשמרת תופעל מיד עם קבלת אישור התשלום. אין צורך לשלם שוב.</p>
          {unavailable && <p className="text-sm text-bronze-700">מערכת האימות עמוסה כרגע. אנחנו ממשיכים לבדוק אוטומטית.</p>}
        </>
      )}
      {state === "delayed" && (
        <>
          <h2 className="font-display text-xl font-bold text-stone-900">אישור התשלום מתעכב</h2>
          <p className="text-sm text-stone-600">
            העסקה עדיין בבדיקה מול חברת הסליקה. <strong>אין לבצע תשלום נוסף.</strong> אם התשלום הושלם, המשמרת תופעל אוטומטית ברגע שהאישור יתקבל.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => { setState("verifying"); setRound((r) => r + 1); }}>
            בדיקת סטטוס העסקה שוב
          </button>
        </>
      )}
      {state === "activated" && (
        <>
          <h2 className="font-display text-2xl font-bold text-stone-900">הרכישה בוצעה בהצלחה!</h2>
          <p className="text-sm text-stone-700">המשמרת הופעלה והמפגשים שלכם שמורים. תודה שבחרתם בהקפסולה!</p>
          <EntryCodePanel order={entryOrder} />
          <button type="button" className="btn btn-secondary btn-sm" onClick={onDismiss}>סגירה</button>
        </>
      )}
      {(state === "failed" || state === "cancelled") && (
        <>
          <h2 className="font-display text-xl font-bold text-stone-900">{state === "failed" ? "התשלום לא אושר" : "התשלום בוטל"}</h2>
          <p className="text-sm text-stone-600">לא בוצע חיוב והמשמרת לא הופעלה. אפשר לחזור ולנסות שוב.</p>
          <button type="button" className="btn btn-primary" onClick={onDismiss}>חזרה לעמוד המשמרות</button>
        </>
      )}
      {(state === "mismatch" || state === "review") && (
        <>
          <h2 className="font-display text-xl font-bold text-stone-900">התשלום הועבר לבדיקה</h2>
          <p className="text-sm text-stone-600">
            התשלום דורש בדיקה של ההנהלה ולכן המשמרת לא הופעלה אוטומטית. ההנהלה קיבלה הודעה ותיצור קשר. <strong>אין לבצע תשלום נוסף.</strong>
          </p>
        </>
      )}
      {state === "not-found" && (
        <>
          <h2 className="font-display text-xl font-bold text-stone-900">לא נמצאה רכישה להצגה</h2>
          <button type="button" className="btn btn-secondary" onClick={onDismiss}>לעמוד המשמרות</button>
        </>
      )}
    </section>
  );
}

// ───────────────────────────── רכישה ממתינה ─────────────────────────────

interface OpenPurchase {
  shiftId: string;
  paymentId: string;
  room: { key: string; name: string };
  weekday: number;
  startDate: string;
  endDate: string;
  totalAgorot: number;
  maxPayments: number;
  holdExpiresAt: string;
  checkoutUrl: string | null;
}

export function OpenShiftPurchase({ onChanged }: { onChanged: () => void }) {
  const [open, setOpen] = useState<OpenPurchase | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();

  const load = useCallback(async () => {
    const res = await api<{ open: OpenPurchase | null }>("/api/shifts/purchase");
    if (res.ok) setOpen(res.data.open);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת הרכישה הפתוחה מהשרת בעת פתיחת העמוד
    void load();
  }, [load]);

  if (!open) return null;

  async function cancel() {
    await run(async () => {
      setError(null);
      const res = await api<{ cancelled: boolean; outcome: string }>("/api/shifts/purchase/cancel", { body: { shiftId: open!.shiftId } });
      if (!res.ok) return setError(res.data.error ?? "לא ניתן לבטל כרגע");
      if (res.data.cancelled) {
        setOpen(null);
        setInfo("הרכישה בוטלה והמפגשים שוחררו.");
        onChanged();
      } else setInfo("התשלום כבר התקבל או בבדיקה, ולכן לא ניתן לבטל. המשמרת תתעדכן בעמוד.");
    });
  }

  return (
    <section className="card p-5 space-y-3" data-testid="open-shift-purchase">
      <h3 className="font-display text-lg font-bold text-stone-900">רכישת משמרת ממתינה לתשלום</h3>
      <p className="text-sm text-stone-600">
        {open.room.name} · {dateLabel(open.startDate)} עד {dateLabel(open.endDate)} · <strong>{shekel(open.totalAgorot)}</strong> ל-12 מפגשים ({installmentsText(open.maxPayments)}). המפגשים שמורים עד {new Date(open.holdExpiresAt).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}.
      </p>
      {error && <Alert variant="soft" tone="error">{error}</Alert>}
      {info && <Alert tone="success">{info}</Alert>}
      <div className="flex flex-wrap gap-2">
        {open.checkoutUrl && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => window.location.assign(open.checkoutUrl!)}>
            המשך לתשלום
          </button>
        )}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={cancel}>
          ביטול הרכישה ושחרור המפגשים
        </button>
      </div>
    </section>
  );
}

// ───────────────────────────── רכישה חדשה ─────────────────────────────

export function NewShiftPurchase({ windows, info }: { windows: ShiftWindowDef[]; info: OnlinePurchaseInfo }) {
  const [roomKey, setRoomKey] = useState<string>(ROOM_KEYS[0]);
  const [windowId, setWindowId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);
  const keyRef = useRef<{ sig: string; key: string } | null>(null);
  const { busy, run } = useSingleFlight();
  const sig = `${roomKey}|${windowId}|${startDate}`;

  async function calc() {
    await run(async () => {
      setError(null);
      setQuote(null);
      const res = await api<Quote>("/api/shifts/purchase/quote", { body: { roomKey, windowId, startDate } });
      if (res.ok) setQuote(res.data as Quote);
      else setError(res.data.error ?? renderMessage("GENERIC_ERROR"));
    });
  }

  async function buy() {
    await run(async () => {
      setError(null);
      // אותו מפתח לאותה בחירה: ניסיון חוזר מחזיר את אותה רכישה (בלי קישור ועסקה נוספים)
      if (!keyRef.current || keyRef.current.sig !== sig) keyRef.current = { sig, key: newClientKey() };
      const res = await api<{ checkoutUrl?: string; status?: string }>("/api/shifts/purchase", { body: { roomKey, windowId, startDate, clientKey: keyRef.current.key, expectedAmountAgorot: quote?.totalAgorot } });
      // המחיר השתנה: מחשבים ומציגים מחדש לפני אישור נוסף
      if (!res.ok && (res.data as { code?: string }).code === "PLAN_CHANGED") setQuote(null);
      if (!res.ok) return setError(paymentAttemptError(res));
      if (res.data.checkoutUrl) {
        setRedirecting(true);
        window.location.assign(res.data.checkoutUrl);
      } else setError(renderMessage("PAYMENT_ERROR_UNKNOWN"));
    });
  }

  const active = windows.filter((w) => w.active);
  const ready = !!windowId && !!startDate;
  return (
    <section className="space-y-4" data-testid="new-shift-purchase">
      <SectionTitle hint={`${info.sessions} מפגשים שבועיים באותו חדר, יום ושעה. מספר התשלומים האפשרי מוצג לפי סכום הרכישה`}>רכישת משמרת</SectionTitle>
      <div className="card p-5 space-y-4">
        <div className="grid sm:grid-cols-3 gap-3">
          <div>
            <label className="field-label" htmlFor="np-room">חדר</label>
            <select id="np-room" className="field" value={roomKey} onChange={(e) => { setRoomKey(e.target.value); setQuote(null); }}>
              {ROOM_KEYS.map((k) => (
                <option key={k} value={k}>{ROOM_LABELS[k]}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="np-win">שעות</label>
            <select id="np-win" className="field" value={windowId} onChange={(e) => { setWindowId(e.target.value); setQuote(null); }}>
              <option value="">בחרו שעות משמרת</option>
              {active.map((w) => (
                <option key={w.id} value={w.id}>{windowLabelOf(w)}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="np-date">תאריך המפגש הראשון</label>
            <input id="np-date" type="date" className="field" value={startDate} min={todayIsoDate()} max={maxStartDate(todayIsoDate())} onChange={(e) => { setStartDate(e.target.value); setQuote(null); }} />
          </div>
        </div>
        <button type="button" className="btn btn-secondary" disabled={busy || !ready} aria-describedby={!ready ? "np-ready-hint" : undefined} onClick={calc}>
          {busy && !quote ? "מחשב..." : "חישוב מחיר ובדיקת זמינות"}
        </button>
        {!ready && (
          <p id="np-ready-hint" className="text-sm text-stone-500">
            {renderMessage("SESSION_SELECT_SLOT")}
          </p>
        )}
        {error && <Alert variant="soft" tone="error">{error}</Alert>}
        {quote && (
          <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 p-4 space-y-2 text-sm" data-testid="shift-quote">
            <p className="text-stone-800">
              מחיר כולל: <strong className="text-lg tabular-nums">{shekel(quote.totalAgorot)}</strong> (כולל מע&quot;מ) · {quote.sessions} מפגשים · {dateLabel(quote.startDate)} עד {dateLabel(quote.endDate)}
            </p>
            <p className="text-stone-600">
              התשלום מתבצע בעסקה אחת מול Grow: <strong>{installmentsText(quote.maxPayments)}</strong>{quote.maxPayments > 1 && " (בכרטיס אשראי, הבחירה בדף התשלום)"}. אין חיוב חודשי, הוראת קבע או שמירת כרטיס באתר.
            </p>
            {quote.postponed.length > 0 && <p className="text-stone-500">מועדים שנדחו (חג או סגירה): {quote.postponed.map((p) => dateLabel(p.date)).join(", ")}. המשמרת מתארכת בהתאם.</p>}
            {quote.conflicts.length > 0 ? (
              <Alert variant="soft" tone="error">
                {renderMessage("SESSION_CONFLICTS")} {quote.conflicts.map((c) => `${dateLabel(c.date)} (${c.reason})`).join(", ")}.
              </Alert>
            ) : (
              <button type="button" className="btn btn-primary" disabled={busy || redirecting} onClick={buy}>
                {redirecting ? "מעבירים לדף התשלום..." : "מעבר לתשלום"}
              </button>
            )}
            <p className="text-xs text-stone-500">המפגשים נשמרים עבורכם עד להשלמת התשלום, ובהיעדר תשלום משוחררים אוטומטית.</p>
          </div>
        )}
      </div>
    </section>
  );
}
