"use client";

import { useCallback, useEffect, useState } from "react";
import { EmptyState, Loading, SectionTitle } from "@/components/ui";
import { Dialog, ToneBadge } from "@/components/shifts/bits";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import { refundReasonLabel } from "@/lib/finance/refund-reasons";
import { Money, fmtDate, fmtDateTime, toAgorot, useIntentKey } from "@/components/finance/bits";

/**
 * ממשק מנהל לפעולות המדיניות: הזמנות (אי הגעה, חריגה, ביטול ע"י הקפסולה, העברת חדר, חוב ביטול מאוחר), כרטיסיות (הארכה,
 * העברת יתרה, מחשבון החזר וביטול עם החזר, היסטוריה), רכישה ידנית, ותור החזרים ידניים ב-Grow.
 * כל פעולה כספית: הצגת ההשלכות והסכום לפני ביצוע, אישור מפורש, מניעת לחיצה כפולה (useSingleFlight + מפתח כוונה),
 * והודעות בעברית. ההרשאה והחישוב נאכפים בשרת; הדפדפן רק מציג.
 */

export interface PolicyAppointment {
  id: string;
  room: { key: string; name: string };
  startTime: string;
  endTime: string;
  status: string;
  paymentStatus: string;
  paidFromBalanceMinutes: number;
  agreedPriceAgorot: number | null;
  noShowAt: string | null;
  overrunMinutes: number | null;
  cancelledByCapsule: boolean;
  isSession: boolean;
}

export interface PolicyPackage {
  id: string;
  hours: number;
  pricePaidAgorot: number;
  minutesRemaining: number;
  minutesTotal: number;
  expiresAt: string;
  expired: boolean;
  cancelledAt: string | null;
  workshop: boolean;
  hasPayment: boolean;
  hasHourlySnapshot: boolean;
  source: string;
  discountAgorot: number;
  history: { id: string; kind: string; reason: string; minutes: number | null; previousExpiresAt: string | null; newExpiresAt: string | null; createdAt: string }[];
}

type Notify = { onDone: (text: string) => void; onError: (text: string) => void; onClose: () => void };

const ROOMS: { key: string; label: string }[] = [
  { key: "ROOM1", label: "קפסולה 1" },
  { key: "ROOM2", label: "קפסולה 2" },
  { key: "ROOM3", label: "קפסולה 3" },
  { key: "ROOM4", label: "קפסולה 4" },
  { key: "ROOM1_2", label: "קפסולה 1+2" },
  { key: "WORKSHOP", label: "חדר סדנאות" },
];

const ADJUSTMENT_LABEL: Record<string, string> = {
  EXTEND: "הארכת תוקף",
  TRANSFER_OUT: "העברת יתרה ללקוח אחר",
  TRANSFER_IN: "התקבלה בהעברה",
  MANUAL_ACTIVATION: "הפעלה ידנית (תשלום מחוץ לאתר)",
  CANCEL_REFUND: "ביטול עם החזר",
};

/** הסבר על השלכות הפעולה, בסגנון הכרטיסים הקיים */
function Note({ children }: { children: React.ReactNode }) {
  return <p className="rounded-xl px-4 py-3 text-sm bg-cream-50 border border-cream-100 text-stone-700">{children}</p>;
}

function Confirm({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

function Buttons({ busy, disabled, onClose, onSubmit, label }: { busy: boolean; disabled: boolean; onClose: () => void; onSubmit: () => void; label: string }) {
  return (
    <div className="flex gap-2 justify-end">
      <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>חזרה</button>
      <button type="button" className="btn btn-primary" disabled={busy || disabled} onClick={onSubmit}>{busy ? "מבצע..." : label}</button>
    </div>
  );
}

const isStarted = (a: PolicyAppointment) => new Date(a.startTime).getTime() <= Date.now();
const isOver = (a: PolicyAppointment) => new Date(a.endTime).getTime() <= Date.now();

export function availableBookingActions(a: PolicyAppointment) {
  if (a.isSession) return [] as string[]; // הזמנות ססיה מטופלות במסך הססיות בלבד
  const out: string[] = [];
  if (a.status === "CONFIRMED") {
    if (isStarted(a) && !a.noShowAt && !a.overrunMinutes) out.push("no-show", "overrun");
    if (!isOver(a)) out.push("capsule-cancel", "transfer");
  }
  if (a.status === "CANCELLED" && !a.cancelledByCapsule && a.paymentStatus !== "PAID") out.push("late-debt");
  return out;
}

const ACTION_LABEL: Record<string, string> = {
  "no-show": "תיעוד אי הגעה",
  overrun: "תיעוד חריגה מזמן השכירות",
  "capsule-cancel": "ביטול ביוזמת הקפסולה",
  transfer: "העברה לחדר חלופי",
  "late-debt": "חוב ביטול מאוחר (ידני)",
};

// ───────────────────────────── הזמנות ─────────────────────────────

export function BookingPolicyDialog({ appt, action, onClose, onDone, onError }: Notify & { appt: PolicyAppointment; action: string }) {
  const base = `/api/admin/finance/bookings/${appt.id}`;
  const { busy, run } = useSingleFlight();
  const [confirm, setConfirm] = useState(false);
  const [reason, setReason] = useState("");
  const [minutes, setMinutes] = useState("15");
  const [charge, setCharge] = useState(true);
  const [verified, setVerified] = useState("");
  const [roomKey, setRoomKey] = useState("");
  const [quote, setQuote] = useState<{ amountAgorot: number; priceSource?: string; covered?: boolean; hourlyAgorot?: number } | null>(null);
  const [needsPrice, setNeedsPrice] = useState(false);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const verifiedAgorot = verified ? toAgorot(verified) : null;

  const loadQuote = useCallback(async () => {
    setQuote(null);
    setQuoteError(null);
    const vp = verifiedAgorot ? `verifiedPriceAgorot=${verifiedAgorot}` : "";
    let url: string | null = null;
    if (action === "no-show") url = `${base}/no-show/quote?${vp}`;
    if (action === "overrun" && charge) {
      const m = Number(minutes);
      if (!Number.isInteger(m) || m <= 0) return;
      url = `${base}/overrun/quote?minutes=${m}&${vp}`;
    }
    if (!url) return;
    const r = await api<{ amountAgorot: number; priceSource?: string; covered?: boolean; hourlyAgorot?: number; needsVerifiedPrice?: boolean }>(url);
    if (r.ok) {
      setQuote(r.data as never);
      setNeedsPrice(false);
    } else {
      setNeedsPrice(!!(r.data as { needsVerifiedPrice?: boolean }).needsVerifiedPrice);
      setQuoteError(r.data.error ?? "לא ניתן לחשב סכום");
    }
  }, [action, base, charge, minutes, verifiedAgorot]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- הצגת הסכום מהשרת לפני אישור
    void loadQuote();
  }, [loadQuote]);

  async function submit() {
    await run(async () => {
      let r;
      const vp = verifiedAgorot ?? undefined;
      if (action === "no-show") r = await api(`${base}/no-show`, { body: { reason, confirm: true, expectedAmountAgorot: quote?.amountAgorot ?? 0, verifiedPriceAgorot: vp } });
      else if (action === "overrun") r = await api(`${base}/overrun`, { body: { minutes: Number(minutes), charge, confirm: charge, expectedAmountAgorot: charge ? quote?.amountAgorot : undefined, verifiedPriceAgorot: vp, reason } });
      else if (action === "capsule-cancel") r = await api(`${base}/capsule-cancel`, { body: { reason } });
      else if (action === "transfer") r = await api(`${base}/transfer`, { body: { toRoomKey: roomKey, reason } });
      else r = await api(`${base}/late-cancel-debt`, { body: { verifiedPriceAgorot: vp, confirm: true, expectedAmountAgorot: verifiedAgorot ?? appt.agreedPriceAgorot, reason } });
      if (r.ok) onDone(`${ACTION_LABEL[action]}: בוצע`);
      else onError(r.data.error ?? "הפעולה נכשלה");
    });
  }

  const needsQuote = action === "no-show" || (action === "overrun" && charge);
  const lateAmount = verifiedAgorot ?? appt.agreedPriceAgorot;
  const ready =
    confirm &&
    (action === "no-show" ? !!quote : true) &&
    (action === "overrun" ? Number(minutes) > 0 && reason.trim().length >= 3 && (!charge || !!quote) : true) &&
    (action === "capsule-cancel" ? reason.trim().length >= 3 : true) &&
    (action === "transfer" ? !!roomKey && reason.trim().length >= 3 : true) &&
    (action === "late-debt" ? !!lateAmount && reason.trim().length >= 3 : true);

  return (
    <Dialog title={ACTION_LABEL[action]} labelId={`bp-${action}`} onClose={onClose}>
      <div className="space-y-3 text-sm" data-testid={`booking-action-${action}`}>
        <p className="text-stone-600">{appt.room.name} · {fmtDateTime(appt.startTime)}{appt.agreedPriceAgorot != null ? ` · מחיר שסוכם: ${shekel(appt.agreedPriceAgorot)}` : " · אין מחיר היסטורי שמור"}</p>

        {action === "overrun" && (
          <>
            <div>
              <label className="field-label" htmlFor="ov-min">דקות חריגה</label>
              <input id="ov-min" className="field" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />
            </div>
            <Confirm checked={charge} onChange={setCharge}>ליצור חיוב יחסי (חוב פתוח; אין חיוב בכרטיס)</Confirm>
          </>
        )}
        {action === "transfer" && (
          <div>
            <label className="field-label" htmlFor="tr-room">חדר יעד (אותה קטגוריית מחיר, פנוי במועד)</label>
            <select id="tr-room" className="field" value={roomKey} onChange={(e) => setRoomKey(e.target.value)}>
              <option value="">בחירה</option>
              {ROOMS.filter((r) => r.key !== appt.room.key).map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          </div>
        )}
        {(needsPrice || (action === "late-debt" && appt.agreedPriceAgorot == null)) && (
          <div>
            <label className="field-label" htmlFor="bp-verified">המחיר שסוכם בהזמנה (₪, מאומת) — אין מחיר שמור להזמנה ישנה</label>
            <input id="bp-verified" className="field" inputMode="decimal" value={verified} onChange={(e) => setVerified(e.target.value)} />
          </div>
        )}

        {needsQuote && (
          <div className="card p-3 bg-cream-50">
            {quote ? (
              quote.covered ? (
                <p>ההזמנה כבר שולמה או נוצלו לה שעות: <strong>לא ייווצר חיוב נוסף</strong> ולא ינוכו שעות.</p>
              ) : (
                <p>סכום החיוב: <Money agorot={quote.amountAgorot} strong /> {quote.priceSource === "ADMIN_VERIFIED" ? "(לפי מחיר מאומת)" : "(לפי המחיר שסוכם בהזמנה, כולל הנחה)"}. יירשם כחוב פתוח, ללא חיוב בכרטיס אשראי.</p>
              )
            ) : (
              <p className="text-stone-500">{quoteError ?? "מחשב סכום..."}</p>
            )}
          </div>
        )}
        {action === "capsule-cancel" && <Note>ההזמנה תבוטל, השעות שנוכו יוחזרו במלואן וחוב משויך יימחל. תשלום בכסף יירשם כהחזר ממתין לביצוע ידני ב-Grow.</Note>}
        {action === "late-debt" && <p>ייווצר חוב ביטול מאוחר בסך {lateAmount ? <Money agorot={lateAmount} strong /> : "—"} (חוב פתוח בלבד).</p>}

        <div>
          <label className="field-label" htmlFor="bp-reason">סיבה / הערה{action === "no-show" ? " (רשות)" : " (חובה)"}</label>
          <textarea id="bp-reason" className="field" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
        <Confirm checked={confirm} onChange={setConfirm}>קראתי את ההשלכות ואני מאשר/ת את הפעולה</Confirm>
        <Buttons busy={busy} disabled={!ready} onClose={onClose} onSubmit={submit} label="אישור וביצוע" />
      </div>
    </Dialog>
  );
}

// ───────────────────────────── כרטיסיות ─────────────────────────────

export function PackagePolicyDialog({ pkg, onClose, onDone, onError }: Notify & { pkg: PolicyPackage }) {
  const [mode, setMode] = useState<"extend" | "transfer" | "refund" | "history">("history");
  const active = !pkg.cancelledAt;
  return (
    <Dialog title={`כרטיסיית ${pkg.hours} שעות${pkg.workshop ? " (סדנאות)" : ""}`} labelId="pkg-dlg" onClose={onClose}>
      <div className="space-y-4 text-sm" data-testid="package-actions">
        <p className="text-stone-600">נותרו {pkg.minutesRemaining}/{pkg.minutesTotal} דק׳ · בתוקף עד {fmtDate(pkg.expiresAt)} · שולם <Money agorot={pkg.pricePaidAgorot} />{pkg.discountAgorot ? ` (כולל הנחת התנסות ${shekel(pkg.discountAgorot)})` : ""}</p>
        <div className="flex flex-wrap gap-2">
          {(["history", "extend", "transfer", "refund"] as const).map((m) => (
            <button key={m} type="button" className={`btn btn-sm ${mode === m ? "btn-primary" : "btn-secondary"}`} disabled={m !== "history" && !active} onClick={() => setMode(m)}>
              {{ history: "היסטוריה", extend: "הארכת תוקף", transfer: "העברת יתרה", refund: "מחשבון החזר וביטול" }[m]}
            </button>
          ))}
        </div>
        {mode === "history" && (
          pkg.history.length === 0 ? <p className="text-stone-500">אין פעולות מנהל על הכרטיסייה.</p> : (
            <ul className="divide-y divide-cream-100">
              {pkg.history.map((h) => (
                <li key={h.id} className="py-2">
                  <p className="font-semibold">{ADJUSTMENT_LABEL[h.kind] ?? h.kind} · <span className="text-stone-400">{fmtDateTime(h.createdAt)}</span></p>
                  <p className="text-xs text-stone-600">{h.reason}{h.minutes ? ` · ${h.minutes} דק׳` : ""}{h.newExpiresAt ? ` · ${h.previousExpiresAt ? fmtDate(h.previousExpiresAt) : ""} ← ${fmtDate(h.newExpiresAt)}` : ""}</p>
                </li>
              ))}
            </ul>
          )
        )}
        {mode === "extend" && <ExtendForm pkg={pkg} onClose={onClose} onDone={onDone} onError={onError} />}
        {mode === "transfer" && <TransferForm pkg={pkg} onClose={onClose} onDone={onDone} onError={onError} />}
        {mode === "refund" && <RefundForm pkg={pkg} onClose={onClose} onDone={onDone} onError={onError} />}
      </div>
    </Dialog>
  );
}

function ExtendForm({ pkg, onClose, onDone, onError }: Notify & { pkg: PolicyPackage }) {
  const [date, setDate] = useState("");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const { busy, run } = useSingleFlight();
  const valid = !!date && new Date(`${date}T23:59:59`).getTime() > new Date(pkg.expiresAt).getTime();
  async function submit() {
    await run(async () => {
      const r = await api(`/api/admin/finance/packages/${pkg.id}/extend`, { body: { newExpiresAt: new Date(`${date}T23:59:59+02:00`).toISOString(), reason } });
      if (r.ok) onDone("תוקף הכרטיסייה הוארך");
      else onError(r.data.error ?? "ההארכה נכשלה");
    });
  }
  return (
    <div className="space-y-3">
      <div>
        <label className="field-label" htmlFor="ex-date">תאריך תפוגה חדש (אחרי {fmtDate(pkg.expiresAt)})</label>
        <input id="ex-date" type="date" className="field" value={date} onChange={(e) => setDate(e.target.value)} />
      </div>
      <div>
        <label className="field-label" htmlFor="ex-reason">סיבת ההארכה (חובה)</label>
        <textarea id="ex-reason" className="field" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <Confirm checked={confirm} onChange={setConfirm}>מאשר/ת הארכה חריגה. השינוי, המנהל והמועד יתועדו בהיסטוריה</Confirm>
      <Buttons busy={busy} disabled={!valid || !confirm || reason.trim().length < 3} onClose={onClose} onSubmit={submit} label="הארכה" />
    </div>
  );
}

function TransferForm({ pkg, onClose, onDone, onError }: Notify & { pkg: PolicyPackage }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<{ id: string; name: string; email: string | null; phone: string | null }[]>([]);
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [minutes, setMinutes] = useState(String(pkg.minutesRemaining));
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const intent = useIntentKey();
  const { busy, run } = useSingleFlight();
  async function search() {
    const r = await api<{ customers: { id: string; name: string; email: string | null; phone: string | null }[] }>(`/api/admin/finance/customers?q=${encodeURIComponent(q)}`);
    if (r.ok) setResults((r.data as { customers: typeof results }).customers);
  }
  const m = Number(minutes);
  async function submit() {
    await run(async () => {
      const r = await api(`/api/admin/finance/packages/${pkg.id}/transfer`, { body: { toUserId: target!.id, minutes: m, reason, clientKey: intent.get() } });
      if (r.ok) {
        intent.renew();
        onDone(`הועברו ${m} דק׳ ל${target!.name}`);
      } else onError(r.data.error ?? "ההעברה נכשלה");
    });
  }
  return (
    <div className="space-y-3">
      <div className="flex gap-2">
        <input aria-label="חיפוש לקוח יעד" className="field" placeholder="שם / אימייל / טלפון" value={q} onChange={(e) => setQ(e.target.value)} />
        <button type="button" className="btn btn-secondary" onClick={search} disabled={q.trim().length < 2}>חיפוש</button>
      </div>
      {results.length > 0 && (
        <ul className="card divide-y divide-cream-100 max-h-40 overflow-y-auto">
          {results.map((c) => (
            <li key={c.id}>
              <button type="button" className={`w-full text-right p-2 ${target?.id === c.id ? "bg-cream-100 font-semibold" : ""}`} onClick={() => setTarget({ id: c.id, name: c.name })}>{c.name} · {c.email ?? c.phone}</button>
            </li>
          ))}
        </ul>
      )}
      <div>
        <label className="field-label" htmlFor="tf-min">דקות להעברה (עד {pkg.minutesRemaining}; מלאה או חלקית)</label>
        <input id="tf-min" className="field" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value.replace(/\D/g, ""))} />
      </div>
      <div>
        <label className="field-label" htmlFor="tf-reason">סיבה (חובה)</label>
        <textarea id="tf-reason" className="field" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <Note>היתרה תעבור באותו סוג ובאותו תוקף ({fmtDate(pkg.expiresAt)}). התשלום המקורי נשאר משויך לרוכש, ולא נוצרות שעות חדשות.</Note>
      <Confirm checked={confirm} onChange={setConfirm}>מאשר/ת העברה של {m || 0} דק׳{target ? ` ל${target.name}` : ""}</Confirm>
      <Buttons busy={busy} disabled={!target || !(m > 0 && m <= pkg.minutesRemaining) || reason.trim().length < 3 || !confirm} onClose={onClose} onSubmit={submit} label="העברה" />
    </div>
  );
}

function RefundForm({ pkg, onClose, onDone, onError }: Notify & { pkg: PolicyPackage }) {
  const [verified, setVerified] = useState("");
  const [quote, setQuote] = useState<{ paidAgorot: number; hourlyAgorot: number; hourlySource: string; usedMinutes: number; transferredOutMinutes: number; usedValueAgorot: number; previousRefundsAgorot: number; suggestedRefundAgorot: number; refundableAgorot: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [override, setOverride] = useState("");
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  const intent = useIntentKey();
  const { busy, run } = useSingleFlight();
  const verifiedAgorot = verified ? toAgorot(verified) : null;

  const load = useCallback(async () => {
    setErr(null);
    const r = await api<NonNullable<typeof quote>>(`/api/admin/finance/packages/${pkg.id}/refund-quote${verifiedAgorot ? `?verifiedHourlyAgorot=${verifiedAgorot}` : ""}`);
    if (r.ok) {
      const q = r.data as NonNullable<typeof quote>;
      setQuote(q);
      setAmount((q.suggestedRefundAgorot / 100).toString());
    } else {
      setQuote(null);
      setErr(r.data.error ?? "לא ניתן לחשב");
    }
  }, [pkg.id, verifiedAgorot]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- חישוב ההצעה בשרת
    void load();
  }, [load]);

  const amountAgorot = amount === "0" ? 0 : toAgorot(amount);
  const differs = quote && amountAgorot !== null && amountAgorot !== quote.suggestedRefundAgorot;
  async function submit() {
    await run(async () => {
      const r = await api(`/api/admin/finance/packages/${pkg.id}/cancel`, { body: { refundAgorot: amountAgorot, verifiedHourlyAgorot: verifiedAgorot ?? undefined, reason, overrideReason: differs ? override : undefined, clientKey: intent.get() } });
      if (r.ok) {
        intent.renew();
        onDone(amountAgorot ? `הכרטיסייה בוטלה. החזר של ${shekel(amountAgorot)} ממתין לביצוע ידני ב-Grow ולתיעוד` : "הכרטיסייה בוטלה ללא החזר");
      } else onError(r.data.error ?? "הביטול נכשל");
    });
  }
  if (!pkg.hasPayment) return <p className="text-stone-600">כרטיסייה שהתקבלה בהעברה אינה מקור כספי. ההחזר, אם בכלל, מחושב על כרטיסיית המקור של הרוכש.</p>;
  return (
    <div className="space-y-3">
      {!pkg.hasHourlySnapshot && (
        <div>
          <label className="field-label" htmlFor="rf-hourly">מחיר שעה רגילה במועד הרכישה (₪, מאומת) — כרטיסייה ישנה ללא נתון שמור</label>
          <input id="rf-hourly" className="field" inputMode="decimal" value={verified} onChange={(e) => setVerified(e.target.value)} />
        </div>
      )}
      {err && <p className="text-stone-500">{err}</p>}
      {quote && (
        <div className="card p-3 bg-cream-50 space-y-1" data-testid="refund-quote">
          <p>שולם בפועל: <Money agorot={quote.paidAgorot} /></p>
          <p>נוצלו: {quote.usedMinutes} דק׳{quote.transferredOutMinutes ? ` (מתוכן ${quote.transferredOutMinutes} הועברו ללקוח אחר)` : ""} × {shekel(quote.hourlyAgorot)} לשעה = <Money agorot={quote.usedValueAgorot} /></p>
          <p>החזרים קודמים: <Money agorot={quote.previousRefundsAgorot} /></p>
          <p>החזר מוצע: <Money agorot={quote.suggestedRefundAgorot} strong /> (הצעה בלבד; אינו מבוצע אוטומטית)</p>
        </div>
      )}
      {quote && (
        <>
          <div>
            <label className="field-label" htmlFor="rf-amount">סכום החזר לאישור (₪; 0 = ללא החזר)</label>
            <input id="rf-amount" className="field" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          {differs && (
            <div>
              <label className="field-label" htmlFor="rf-override">סיבת החריגה מההצעה (חובה, למשל דרישת דין)</label>
              <textarea id="rf-override" className="field" rows={2} maxLength={300} value={override} onChange={(e) => setOverride(e.target.value)} />
            </div>
          )}
          <div>
            <label className="field-label" htmlFor="rf-reason">סיבת הביטול (חובה)</label>
            <textarea id="rf-reason" className="field" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <Note>הכרטיסייה תבוטל ויתרת {pkg.minutesRemaining} הדקות תאופס באותה פעולה. ההחזר יירשם כממתין לביצוע ידני ב-Grow; ללקוח לא יוצג &quot;בוצע&quot; לפני התיעוד.</Note>
          <Confirm checked={confirm} onChange={setConfirm}>מאשר/ת ביטול כרטיסייה {amountAgorot ? `והחזר של ${shekel(amountAgorot)}` : "ללא החזר"}</Confirm>
          <Buttons busy={busy} disabled={amountAgorot === null || reason.trim().length < 3 || !confirm || (!!differs && override.trim().length < 3)} onClose={onClose} onSubmit={submit} label="ביטול כרטיסייה" />
        </>
      )}
    </div>
  );
}

// ───────────────────────────── רכישה ידנית ─────────────────────────────

export function ManualPurchaseDialog({ userId, onClose, onDone, onError }: Notify & { userId: string }) {
  const [hours, setHours] = useState("5");
  const [workshop, setWorkshop] = useState(false);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("CASH");
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState("");
  const [confirm, setConfirm] = useState(false);
  const intent = useIntentKey();
  const { busy, run } = useSingleFlight();
  const amountAgorot = toAgorot(amount);
  async function submit() {
    await run(async () => {
      const r = await api<{ listPriceAgorot: number }>(`/api/admin/finance/packages/manual`, { body: { userId, hours: Number(hours), workshop, amountAgorot, method, paidOn, reference, confirmReceived: true, clientKey: intent.get() } });
      if (r.ok) {
        intent.renew();
        onDone(`הכרטיסייה הופעלה (מחיר מחירון ${shekel((r.data as { listPriceAgorot: number }).listPriceAgorot)})`);
      } else onError(r.data.error ?? "ההפעלה נכשלה");
    });
  }
  return (
    <Dialog title="רכישה ידנית (מזומן / העברה בנקאית)" labelId="manual-buy" onClose={onClose}>
      <div className="space-y-3 text-sm" data-testid="manual-purchase">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="field-label" htmlFor="mp-hours">כרטיסייה</label>
            <select id="mp-hours" className="field" value={hours} onChange={(e) => setHours(e.target.value)}>
              <option value="5">5 שעות</option><option value="10">10 שעות</option><option value="20">20 שעות</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="mp-method">אמצעי תשלום</label>
            <select id="mp-method" className="field" value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="CASH">מזומן</option><option value="BANK_TRANSFER">העברה בנקאית</option>
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="mp-amount">סכום שהתקבל (₪)</label>
            <input id="mp-amount" className="field" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="mp-date">מועד קבלת התשלום</label>
            <input id="mp-date" type="date" className="field" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
          </div>
        </div>
        <Confirm checked={workshop} onChange={setWorkshop}>כרטיסיית חדר סדנאות</Confirm>
        <div>
          <label className="field-label" htmlFor="mp-ref">אסמכתה{method === "BANK_TRANSFER" ? " (חובה)" : " (רשות)"}</label>
          <input id="mp-ref" className="field" value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
        <Note>לא תיפתח עסקת Grow. הסכום, האמצעי, המועד והמנהל יתועדו, והקבלה מופקת ב-Finbot מחוץ לאתר.</Note>
        <Confirm checked={confirm} onChange={setConfirm}>אני מאשר/ת שהתשלום התקבל בפועל</Confirm>
        <Buttons busy={busy} disabled={!amountAgorot || !paidOn || !confirm || (method === "BANK_TRANSFER" && reference.trim().length < 3)} onClose={onClose} onSubmit={submit} label="הפעלת כרטיסייה" />
      </div>
    </Dialog>
  );
}

// ───────────────────────────── החזרים ידניים ─────────────────────────────

interface ManualRefund {
  refundId: string;
  amountAgorot: number;
  reason: string | null;
  requestedAt: string;
  payment: { id: string; purpose: string; amountAgorot: number; provider: string; appointmentId: string | null; hasProviderTransaction: boolean };
  user: { id: string; name: string };
}

/** תור החזרים שממתינים לביצוע ידני ב-Grow (Make אינו תומך בהחזרים) ותיעוד החזר שבוצע. וגם תשלומים שממתינים מעל 48 שעות */
export function ManualRefundsPanel({ version, onChanged, tell }: { version: number; onChanged: () => void; tell: (tone: "success" | "error", text: string) => void }) {
  const [rows, setRows] = useState<ManualRefund[] | null>(null);
  const [stale, setStale] = useState<{ id: string; purpose: string; amountAgorot: number; createdAt: string; user: { id: string; name: string } }[]>([]);
  const [open, setOpen] = useState<ManualRefund | null>(null);
  const load = useCallback(async () => {
    const [a, b] = await Promise.all([api<{ refunds: ManualRefund[] }>("/api/admin/finance/manual-refunds"), api<{ payments: typeof stale }>("/api/admin/finance/stale-payments")]);
    setRows(a.ok ? (a.data as { refunds: ManualRefund[] }).refunds : []);
    setStale(b.ok ? (b.data as { payments: typeof stale }).payments : []);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת התור מהשרת
    void load();
  }, [load, version]);
  if (!rows) return <Loading />;
  return (
    <div className="space-y-6" data-testid="manual-refunds">
      <section>
        <SectionTitle hint="יש לבצע את ההחזר במערכת Grow ואז לתעד כאן סכום, מועד ואסמכתה">החזרים הממתינים לטיפול ידני</SectionTitle>
        {rows.length === 0 ? (
          <EmptyState icon="list">אין החזרים ממתינים.</EmptyState>
        ) : (
          <div className="card overflow-x-auto mt-3">
            <table className="table-base">
              <thead><tr><th scope="col">נדרש</th><th scope="col">לקוח</th><th scope="col">סכום החזר</th><th scope="col">העסקה המקורית</th><th scope="col">סיבה</th><th scope="col"><span className="sr-only">פעולות</span></th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.refundId}>
                    <td className="text-xs">{fmtDate(r.requestedAt)}</td>
                    <td>{r.user.name}</td>
                    <td><Money agorot={r.amountAgorot} strong /></td>
                    <td className="text-xs">{r.payment.purpose} · <Money agorot={r.payment.amountAgorot} /> · {r.payment.provider === "manual" ? "תשלום ידני" : "Grow"}</td>
                    <td className="text-xs">{refundReasonLabel(r.reason)}</td>
                    <td><button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(r)}>סימון כבוצע</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section>
        <SectionTitle hint="עברו אימות אחרון ללא הכרעה; אין ביטול או חיוב אוטומטי">תשלומים שממתינים מעל 48 שעות</SectionTitle>
        {stale.length === 0 ? <p className="text-sm text-stone-500 mt-2">אין.</p> : (
          <ul className="card divide-y divide-cream-100 mt-3 text-sm">
            {stale.map((p) => <li key={p.id} className="p-3 flex justify-between"><span>{p.user.name} · {p.purpose} · {fmtDateTime(p.createdAt)}</span><Money agorot={p.amountAgorot} /></li>)}
          </ul>
        )}
      </section>
      {open && <CompleteRefundDialog refund={open} onClose={() => setOpen(null)} onDone={(t) => { setOpen(null); tell("success", t); onChanged(); void load(); }} onError={(t) => tell("error", t)} />}
    </div>
  );
}

function CompleteRefundDialog({ refund, onClose, onDone, onError }: Notify & { refund: ManualRefund }) {
  const [amount, setAmount] = useState((refund.amountAgorot / 100).toString());
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [reference, setReference] = useState("");
  const [confirm, setConfirm] = useState(false);
  const { busy, run } = useSingleFlight();
  const amountAgorot = toAgorot(amount);
  async function submit() {
    await run(async () => {
      const r = await api(`/api/admin/finance/manual-refunds/${refund.refundId}/complete`, { body: { amountAgorot, refundedOn: date, reference } });
      if (r.ok) onDone(`ההחזר של ${shekel(amountAgorot!)} תועד כבוצע`);
      else onError(r.data.error ?? "התיעוד נכשל");
    });
  }
  return (
    <Dialog title="תיעוד החזר שבוצע ב-Grow" labelId="mr-done" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <p>{refund.user.name} · בקשת החזר <Money agorot={refund.amountAgorot} strong /></p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="field-label" htmlFor="mr-amount">סכום שהוחזר (₪)</label>
            <input id="mr-amount" className="field" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="mr-date">מועד ההחזר</label>
            <input id="mr-date" type="date" className="field" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
        </div>
        <div>
          <label className="field-label" htmlFor="mr-ref">אסמכתה (מזהה ההחזר ב-Grow, חובה)</label>
          <input id="mr-ref" className="field" value={reference} onChange={(e) => setReference(e.target.value)} />
        </div>
        <Confirm checked={confirm} onChange={setConfirm}>ההחזר בוצע בפועל ב-Grow בסכום ובמועד שהוזנו</Confirm>
        <Buttons busy={busy} disabled={!amountAgorot || reference.trim().length < 3 || !confirm} onClose={onClose} onSubmit={submit} label="תיעוד" />
      </div>
    </Dialog>
  );
}

export { ACTION_LABEL as BOOKING_ACTION_LABEL, ToneBadge };
