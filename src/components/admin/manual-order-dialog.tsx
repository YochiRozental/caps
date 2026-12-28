"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Loading } from "@/components/ui";
import { Dialog } from "@/components/shifts/bits";
import { PaymentLink } from "@/components/shifts/payment-link";
import { DayHours } from "@/components/hours-summary";
import { AdminCheckout } from "@/components/payments/admin-checkout";
import { AdminEntryCodeSend, type EntryCodeOrder } from "@/components/entry-code-panel";
import { AdminPricingPanel, REGULAR_PRICING, resolvePricing, type PricingState } from "@/components/payments/admin-pricing-panel";
import { CustomerPicker } from "@/components/admin/customer-picker";
import type { CustomerRef } from "@/components/admin/shared";
import { CommonMethods, ManualReceiptFields, emptyReceipt, isManualPay, receiptReady, type PayMethod } from "@/components/admin/payment-options";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import { customHoursError, customPriceError } from "@/lib/payments/custom-package";
import type { CatalogCard } from "@/lib/payments/catalog";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { buildTimeOptions, combineDateAndTime, todayIsoDate, ADMIN_DURATION_OPTIONS } from "@/lib/slots";
import { fitsOpening, parseTimeOption } from "@/lib/opening-hours";
import { useDayHours } from "@/lib/use-day-hours";
import { maxStartDate, parseIso, weekdayOf } from "@/lib/shifts/calendar";
import { windowLabelOf, windowPriceFor, type ShiftWindowDef } from "@/lib/shifts/windows";
import { WEEKDAY_NAMES } from "@/lib/shifts/labels";
import { renderMessage } from "@/lib/booking-messages";
import type { RoomKey } from "@/generated/prisma/client";

export type OrderKind = "BOOKING" | "PACKAGE" | "SHIFT";

export const ORDER_TITLE: Record<OrderKind, string> = { BOOKING: "הזמנה חדשה", PACKAGE: "רכישת כרטיסייה", SHIFT: "הזמנת משמרת" };

const TIME_OPTIONS = buildTimeOptions();
const newKey = () => globalThis.crypto.randomUUID().replace(/-/g, "");

/**
 * "יצירה ידנית עבור לקוח": חלון אחד לשלושת סוגי היצירה ולכל אמצעי התשלום, זהה במסכים המרכזיים, בכרטיס הלקוח ובכרטיס
 * הכספי. שלבים באותו חלון: לקוח (אם לא נבחר), פרטים, מחיר סופי ואפשרויות תשלום. החלון אינו מחליט על דבר: המחיר, הזמינות
 * וההרשאה נקבעים בשרת.
 */
export function ManualOrderDialog({
  kind,
  customer,
  resumeHold,
  onClose,
  onDone,
  onChanged,
}: {
  kind: OrderKind;
  customer?: CustomerRef;
  /** החזקה קיימת (חזרה מדף התשלום): נפתח ישר בשלב התשלום */
  resumeHold?: string;
  onClose: () => void;
  onDone: (text: string) => void;
  /** נתונים השתנו בלי שהחלון נסגר (למשל נוצרה החזקה או נשלח קישור) */
  onChanged?: () => void;
}) {
  const [picked, setPicked] = useState<CustomerRef | undefined>(customer);
  const name = picked?.name ?? "הלקוח";
  const title = `${ORDER_TITLE[kind]}${picked ? ` · ${picked.name}` : ""}`;

  return (
    <Dialog title={title} labelId="manual-order" onClose={onClose}>
      <div className="space-y-4" data-testid="manual-order" data-kind={kind}>
        {!picked && !resumeHold ? (
          <CustomerPicker autoFocus onPick={setPicked} />
        ) : (
          <>
            {!customer && picked && (
              <button type="button" className="text-sm text-brand-700 underline" onClick={() => setPicked(undefined)}>
                החלפת לקוח
              </button>
            )}
            {kind === "BOOKING" ? (
              <BookingStep userId={picked?.id ?? ""} name={name} resumeHold={resumeHold} onDone={onDone} onChanged={onChanged} />
            ) : (
              <PurchaseStep kind={kind} userId={picked!.id} name={name} onDone={onDone} onChanged={onChanged} />
            )}
          </>
        )}
        <div className="flex justify-end">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            סגירה
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// ───────────────────────────── הזמנת חדר ─────────────────────────────

function BookingStep({ userId, name, resumeHold, onDone, onChanged }: { userId: string; name: string; resumeHold?: string; onDone: (t: string) => void; onChanged?: () => void }) {
  const [hold, setHold] = useState(resumeHold ?? null);
  const [roomKey, setRoomKey] = useState<RoomKey>("ROOM1");
  const [date, setDate] = useState(todayIsoDate());
  const [chosenTime, setTime] = useState("08:00");
  const [timeTouched, setTimeTouched] = useState(false);
  const [duration, setDuration] = useState(30);
  const [notes, setNotes] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();

  // שעות הפעילות של התאריך הנבחר (מקור מרכזי). יום סגור חוסם גם מנהל; מחוץ לשעות בימי פעילות - חריג מנהל
  const { day } = useDayHours(date);
  const dayClosed = !!day?.closed;
  // שבת וחג חוסמים גם מנהל: שעות שמחוץ למגבלה אינן מוצעות בכלל
  const allowed = (t: string) =>
    parseTimeOption(t) >= (day?.limit?.earliestStartMinutes ?? 0) && parseTimeOption(t) + duration <= (day?.limit?.latestEndMinutes ?? Infinity);
  const inside = (t: string) => !!day && fitsOpening(day, parseTimeOption(t), parseTimeOption(t) + duration);
  const open = TIME_OPTIONS.filter(inside);
  const outside = TIME_OPTIONS.filter((t) => !inside(t) && allowed(t));
  const time = timeTouched ? chosenTime : (open[0] ?? chosenTime);
  const selectedOutside = !!day && !dayClosed && !inside(time);
  // לתצוגה בלבד (ההרשאה והזמינות נקבעות בשרת). מתעדכן בכל שינוי של תאריך או שעה
  const [now, setNow] = useState(() => Date.now());
  const retroactive = !dayClosed && combineDateAndTime(date, time).getTime() < now;

  async function createHold() {
    await run(async () => {
      setError(null);
      const start = combineDateAndTime(date, time);
      // החזקה בלבד (10 דקות); ההזמנה מאושרת רק אחרי בחירת אמצעי התשלום
      const res = await api<{ appointmentId: string }>("/api/admin/payments/holds", {
        body: { userId, roomKey, startTime: start.toISOString(), endTime: new Date(start.getTime() + duration * 60000).toISOString(), notes },
      });
      if (!res.ok) return setError(res.status === 404 ? renderMessage("MANUAL_BOOKING_PAYMENTS_OFF") : (res.data.error ?? renderMessage("GENERIC_ERROR")));
      setHold((res.data as { appointmentId: string }).appointmentId);
      onChanged?.();
    });
  }

  if (hold) {
    return <AdminCheckout appointmentId={hold} customerName={name} onConfirmed={(who) => onDone(`ההזמנה של ${who} אושרה`)} onCancelled={() => { setHold(null); onChanged?.(); }} />;
  }

  return (
    <form
      className="space-y-4 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        void createHold();
      }}
    >
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <label htmlFor="new-room" className="field-label">חדר</label>
          <select id="new-room" value={roomKey} onChange={(e) => setRoomKey(e.target.value as RoomKey)} className="field">
            {ROOM_KEYS.map((key) => (
              <option key={key} value={key}>{ROOM_LABELS[key]}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="new-duration" className="field-label">משך</label>
          <select id="new-duration" value={duration} onChange={(e) => setDuration(Number(e.target.value))} className="field">
            {ADMIN_DURATION_OPTIONS.map((o) => (
              <option key={o.minutes} value={o.minutes}>{o.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor="new-date" className="field-label">תאריך</label>
          <input id="new-date" type="date" value={date} onChange={(e) => { setDate(e.target.value); setTimeTouched(false); setNow(Date.now()); }} className="field" />
        </div>
        <div>
          <label htmlFor="new-time" className="field-label">שעה</label>
          <select id="new-time" value={time} onChange={(e) => { setTime(e.target.value); setTimeTouched(true); setNow(Date.now()); }} disabled={dayClosed} className="field">
            {dayClosed ? (
              <option value={time}>{time}</option>
            ) : (
              <>
                {open.length > 0 && (
                  <optgroup label="בשעות הפעילות">
                    {open.map((t) => <option key={t} value={t}>{t}</option>)}
                  </optgroup>
                )}
                <optgroup label="מחוץ לשעות הפעילות (חריג מנהל)">
                  {outside.map((t) => <option key={t} value={t}>{t} · מחוץ לפעילות</option>)}
                </optgroup>
              </>
            )}
          </select>
        </div>
      </div>

      <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-3 space-y-2" aria-live="polite">
        <p className="font-semibold text-stone-600">שעות הפעילות בתאריך הנבחר:</p>
        {dayClosed ? (
          <p className="font-semibold text-red-700">{day?.note ? `סגור (${day.note})` : "היום הוגדר כסגור"} — לא ניתן להזמין בו קליניקה, גם למנהל.</p>
        ) : day ? (
          <>
            <DayHours day={day} />
            {selectedOutside && <p className="font-semibold text-amber-800">השעה שנבחרה מחוץ לשעות הפעילות. כמנהל אפשר לקבוע בה הזמנה (חריג).</p>}
          </>
        ) : (
          <p className="text-stone-500">טוען...</p>
        )}
      </div>

      {retroactive && (
        <p className="rounded-xl bg-amber-50 ring-1 ring-amber-200 px-4 py-3 font-semibold text-amber-800" role="status" data-testid="retro-notice">
          המועד שנבחר כבר עבר: ההזמנה תירשם כרטרואקטיבית. לא נשלחים ללקוח אישור או תזכורת.
        </p>
      )}

      <div>
        <label htmlFor="new-notes" className="field-label">הערות</label>
        <input id="new-notes" value={notes} onChange={(e) => setNotes(e.target.value)} className="field" />
      </div>
      {error && <Alert tone="error">{error}</Alert>}
      <button type="submit" className="btn btn-primary w-full" disabled={busy || dayClosed} data-testid="order-continue">
        {busy ? "בודק זמינות..." : "המשך למחיר ולתשלום"}
      </button>
    </form>
  );
}

/** אחרי הפעלת משמרת: אם אין כפתור להציג (אין מייל או קוד) החלון נסגר כרגיל */
function ActivatedShift({ text, shiftId, onDone }: { text: string; shiftId?: string; onDone: (t: string) => void }) {
  const order = useMemo<EntryCodeOrder>(() => ({ kind: "SHIFT", shiftId }), [shiftId]);
  const [codeButton, setCodeButton] = useState(false);
  return (
    <div className="space-y-3 text-sm" data-testid="order-activated">
      <Alert tone="success">{text}</Alert>
      <AdminEntryCodeSend order={order} onReady={(available) => (available ? setCodeButton(true) : onDone(text))} />
      {codeButton && (
        <button type="button" className="btn btn-primary w-full" onClick={() => onDone(text)}>
          סיום
        </button>
      )}
    </div>
  );
}

// ───────────────────────────── כרטיסייה ומשמרת ─────────────────────────────

interface Quote {
  listAgorot: number;
  cardAvailable: boolean;
  manualAvailable: boolean;
  conflicts?: { date: string; reason: string }[];
}

interface Created {
  status: "ACTIVE" | "AWAITING_PAYMENT";
  shiftId?: string;
  paymentId?: string;
  checkoutUrl?: string;
  amountAgorot: number;
}

function PurchaseStep({ kind, userId, name, onDone, onChanged }: { kind: "PACKAGE" | "SHIFT"; userId: string; name: string; onDone: (t: string) => void; onChanged?: () => void }) {
  const [chosenHours, setHours] = useState(5);
  const [catalog, setCatalog] = useState<CatalogCard[] | null>(null);
  const [workshop, setWorkshop] = useState(false);
  // כרטיסייה מותאמת אישית: הערכים כפי שהוקלדו (מחיר בשקלים)
  const [custom, setCustom] = useState(false);
  const [hoursText, setHoursText] = useState("");
  const [priceText, setPriceText] = useState("");
  const [windows, setWindows] = useState<ShiftWindowDef[] | null>(null);
  const [roomKey, setRoomKey] = useState("ROOM3");
  const [windowId, setWindowId] = useState("");
  const [startDate, setStartDate] = useState(todayIsoDate());
  // התוצאה נשמרת יחד עם הבחירה שעבורה חושבה: מחיר של בחירה קודמת לעולם לא מוצג
  const [quoted, setQuoted] = useState<{ for: string; quote?: Quote; error?: string } | null>(null);
  const [method, setMethod] = useState<PayMethod | null>(null);
  const [pricing, setPricing] = useState<PricingState>(REGULAR_PRICING);
  const [receipt, setReceipt] = useState(emptyReceipt);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<Created | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  // משמרת שהופעלה: לפני סגירת החלון מוצע לשלוח ללקוח את קוד הכניסה
  const [activated, setActivated] = useState<{ text: string; shiftId?: string } | null>(null);
  const clientKey = useRef(newKey());
  const { busy, run } = useSingleFlight();

  const weekday = parseIso(startDate) ? weekdayOf(startDate) : null;
  const dayError = kind !== "SHIFT" ? null : weekday === null ? "יש לבחור תאריך התחלה" : weekday === 6 ? "אין משמרות בשבת: יש לבחור יום אחר" : null;
  const cards = (catalog ?? []).filter((c) => c.active && c.workshop === workshop);
  const hours = cards.some((c) => c.hours === chosenHours) ? chosenHours : (cards[0]?.hours ?? chosenHours);
  const customHours = /^\d+$/.test(hoursText.trim()) ? Number(hoursText.trim()) : null;
  const customPrice = /^\d+(\.\d{1,2})?$/.test(priceText.trim()) ? Math.round(Number(priceText.trim()) * 100) : null;
  const customError = kind !== "PACKAGE" || !custom ? null : (customHoursError(customHours) ?? customPriceError(customPrice));
  const selection = kind === "PACKAGE" ? (custom ? { kind, userId, workshop, custom: true, hours: customHours, priceAgorot: customPrice } : { kind, userId, hours, workshop }) : { kind, userId, roomKey, windowId, startDate };
  const selectionKey = JSON.stringify(selection);
  const ready = kind === "PACKAGE" ? !customError && (custom || cards.length > 0) : !!windowId && !dayError;
  const current = ready && quoted?.for === selectionKey ? quoted : null;
  const quote = current?.quote;

  useEffect(() => {
    if (kind !== "PACKAGE") return;
    api<{ cards: CatalogCard[] }>("/api/admin/packages/catalog").then((res) => {
      if (!res.ok) return setError(res.data.error ?? "לא ניתן לטעון את הכרטיסיות");
      setCatalog((res.data as { cards: CatalogCard[] }).cards);
    });
  }, [kind]);

  useEffect(() => {
    if (kind !== "SHIFT") return;
    api<{ windows: ShiftWindowDef[] }>("/api/admin/shifts/windows").then((res) => {
      if (!res.ok) return setError(res.data.error ?? "לא ניתן לטעון את שעות המשמרות");
      const active = (res.data as { windows: ShiftWindowDef[] }).windows.filter((w) => w.active);
      setWindows(active);
      setWindowId((cur) => cur || active[0]?.id || "");
    });
  }, [kind]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    api<Quote>("/api/admin/orders/quote", { body: JSON.parse(selectionKey) }).then((res) => {
      if (cancelled) return;
      setQuoted(res.ok ? { for: selectionKey, quote: res.data as Quote } : { for: selectionKey, error: res.data.error ?? "לא ניתן לחשב מחיר" });
    });
    return () => {
      cancelled = true;
    };
  }, [selectionKey, ready]);

  // במותאמת אישית אין תמחור מנהל נוסף: המחיר שהוזן הוא המחיר
  const resolved = resolvePricing(quote?.listAgorot ?? 0, custom ? REGULAR_PRICING : pricing);
  const gift = kind === "PACKAGE" && custom && quote?.listAgorot === 0;
  const final = (kind === "PACKAGE" ? resolved.result?.finalAgorot : undefined) ?? quote?.listAgorot ?? 0;
  const active: PayMethod | null = method === "card" && !quote?.cardAvailable ? null : (method ?? (quote?.cardAvailable ? "card" : null));
  const blocked = !quote || !!quote.conflicts?.length || (gift ? !quote.manualAvailable : !active || (kind === "PACKAGE" && !resolved.valid) || (isManualPay(active) && !receiptReady(active, receipt)));

  async function submit() {
    await run(async () => {
      setError(null);
      const res = await api<Created>("/api/admin/orders", {
        body: {
          ...selection,
          method: gift ? "GIFT" : active === "card" ? "CARD" : active,
          clientKey: clientKey.current,
          expectedAgorot: final,
          ...(kind === "PACKAGE" ? { pricing: resolved.result ? resolved.input : { mode: "REGULAR" } } : {}),
          ...(!gift && isManualPay(active) ? { paidOn: receipt.paidOn, reference: receipt.reference, confirmReceived: receipt.confirm } : {}),
        },
      });
      if (!res.ok) {
        setError(res.data.error ?? "היצירה נכשלה");
        // תשובה ודאית מהשרת: הניסיון הבא הוא כוונה חדשה. ניתוק (status 0) שומר את המפתח כדי לא ליצור פעמיים
        if (res.status !== 0) clientKey.current = newKey();
        return;
      }
      const data = res.data as Created;
      if (data.status === "ACTIVE") {
        const text = `${name}: ${kind === "PACKAGE" ? "הכרטיסייה הופעלה" : "המשמרת הופעלה"}${gift ? " (שעות במתנה)" : active === "DEFERRED" ? " (טרם שולם: נרשם חוב)" : ""}`;
        if (kind === "SHIFT") setActivated({ text, shiftId: data.shiftId });
        else onDone(text);
      } else {
        setCreated(data);
        onChanged?.();
      }
    });
  }

  async function check() {
    await run(async () => {
      const res = await api<{ outcome?: string }>(`/api/payments/${created!.paymentId}`);
      const outcome = res.ok ? (res.data as { outcome?: string }).outcome : undefined;
      if (outcome === "PACKAGE_ACTIVATED" || outcome === "SHIFT_ACTIVATED" || outcome === "ALREADY_ACTIVATED") {
        const text = `${name}: התשלום אומת ו${kind === "PACKAGE" ? "הכרטיסייה הופעלה" : "המשמרת הופעלה"}`;
        if (kind === "SHIFT") setActivated({ text, shiftId: created!.shiftId });
        else onDone(text);
      } else setStatus(res.ok ? "התשלום טרם אושר על ידי הסליקה" : (res.data.error ?? "לא ניתן לבדוק כעת"));
    });
  }

  if (activated) return <ActivatedShift text={activated.text} shiftId={activated.shiftId} onDone={onDone} />;

  if (created) {
    return (
      <div className="space-y-3 text-sm" data-testid="order-awaiting">
        <p>
          ממתין לתשלום של <strong>{shekel(created.amountAgorot)}</strong>. {kind === "PACKAGE" ? "הכרטיסייה תופעל" : "המשמרת תופעל"} רק אחרי אישור תקין מהסליקה.
        </p>
        {created.checkoutUrl ? <PaymentLink url={created.checkoutUrl} /> : <Alert tone="error">לא התקבל קישור תשלום. הרכישה מופיעה ברשימה כממתינה.</Alert>}
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !created.paymentId} onClick={check}>
          בדיקת סטטוס עכשיו
        </button>
        {status && <p role="status" className="text-stone-600">{status}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-4 text-sm">
      {kind === "PACKAGE" ? (
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="field-label" htmlFor="mo-hours">כרטיסייה</label>
            <select
              id="mo-hours"
              className="field"
              value={custom ? "custom" : hours}
              onChange={(e) => {
                setCustom(e.target.value === "custom");
                if (e.target.value !== "custom") setHours(Number(e.target.value));
              }}
            >
              {cards.map((c) => (
                <option key={c.id} value={c.hours}>{c.name === `${c.hours} שעות` ? c.name : `${c.name} (${c.hours} שעות)`}</option>
              ))}
              <option value="custom">כרטיסייה מותאמת אישית</option>
            </select>
          </div>
          <label className="flex items-end gap-2 pb-2.5">
            <input type="checkbox" checked={workshop} onChange={(e) => setWorkshop(e.target.checked)} />
            <span>כרטיסיית חדר סדנאות</span>
          </label>
          {custom && (
            <>
              <div>
                <label className="field-label" htmlFor="mo-custom-hours">מספר שעות</label>
                <input id="mo-custom-hours" className="field" inputMode="numeric" dir="ltr" value={hoursText} onChange={(e) => setHoursText(e.target.value)} />
              </div>
              <div>
                <label className="field-label" htmlFor="mo-custom-price">מחיר כולל (₪; 0 = מתנה)</label>
                <input id="mo-custom-price" className="field" inputMode="decimal" dir="ltr" value={priceText} onChange={(e) => setPriceText(e.target.value)} />
              </div>
              <p className="sm:col-span-2 text-stone-600" aria-live="polite" data-testid="custom-per-hour">
                {customError ? (hoursText || priceText ? <span className="text-red-700">{customError}</span> : "יש להזין מספר שעות ומחיר כולל") : <>מחיר לשעה: <strong>{shekel(Math.round(customPrice! / customHours!))}</strong></>}
              </p>
            </>
          )}
        </div>
      ) : !windows ? (
        <Loading />
      ) : (
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="field-label" htmlFor="cs-room">חדר</label>
            <select id="cs-room" className="field" value={roomKey} onChange={(e) => setRoomKey(e.target.value)}>
              {ROOM_KEYS.map((k) => <option key={k} value={k}>{ROOM_LABELS[k]}</option>)}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="cs-window">שעות המשמרת</label>
            <select id="cs-window" className="field" value={windowId} onChange={(e) => setWindowId(e.target.value)}>
              {windows.map((w) => <option key={w.id} value={w.id}>{windowLabelOf(w)} · {shekel(windowPriceFor(w, roomKey) * 3)}</option>)}
            </select>
          </div>
          <div>
            <label className="field-label" htmlFor="cs-start">תאריך התחלה</label>
            <input id="cs-start" type="date" className="field" value={startDate} min={todayIsoDate()} max={maxStartDate(todayIsoDate())} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <span className="field-label" id="cs-day-label">יום בשבוע</span>
            <p className="field bg-cream-50 text-stone-700" aria-labelledby="cs-day-label" aria-live="polite" data-testid="cs-day">
              {weekday === null || weekday === 6 ? "—" : `יום ${WEEKDAY_NAMES[weekday]}`}
            </p>
            <p className="text-xs text-stone-500 mt-1">נגזר מתאריך ההתחלה, שהוא המפגש הראשון</p>
          </div>
        </div>
      )}

      {dayError && <Alert tone="error">{dayError}</Alert>}
      {kind === "PACKAGE" && !custom && catalog && cards.length === 0 && <Alert tone="error">אין כרטיסייה פעילה מסוג זה. אפשר להגדיר בלשונית &quot;כרטיסיות ומחירים&quot;, או לבחור כרטיסייה מותאמת אישית.</Alert>}
      {kind === "PACKAGE" && !custom && !catalog && <Loading />}
      {current?.error && <Alert tone="error">{current.error}</Alert>}
      {ready && !current && <Loading />}

      {quote && (
        <>
          {!!quote.conflicts?.length && (
            <Alert tone="error">
              <span className="block font-semibold">לא ניתן לקבוע את כל 12 המפגשים:</span>
              {[...new Set(quote.conflicts.map((c) => c.reason))].map((reason) => (
                <span key={reason} className="block">{`${reason} (${quote.conflicts!.filter((c) => c.reason === reason).map((c) => c.date.split("-").reverse().join(".")).join(", ")})`}</span>
              ))}
            </Alert>
          )}
          <p className="flex items-baseline justify-between gap-3">
            <span className="font-semibold text-stone-700">{kind === "SHIFT" ? "מחיר סופי ל-12 מפגשים" : "מחיר סופי"}</span>
            <span className="font-display text-2xl font-bold text-brand-800" data-testid="order-final-price">{shekel(final)}</span>
          </p>
          {kind === "PACKAGE" && !custom && <AdminPricingPanel listAgorot={quote.listAgorot} state={pricing} onChange={setPricing} disabled={busy} />}
          {gift ? (
            <p className="text-xs text-stone-500">{quote.manualAvailable ? "הענקת שעות במתנה: הפעלה מיידית, ללא תשלום וללא חוב." : "הענקת שעות במתנה אינה פעילה בסביבה זו."}</p>
          ) : (
            <div role="radiogroup" aria-label="אמצעי תשלום" className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <CommonMethods active={active} onSelect={setMethod} cardAvailable={quote.cardAvailable} manualAvailable={quote.manualAvailable} />
            </div>
          )}
          {!gift && isManualPay(active) && <ManualReceiptFields method={active} value={receipt} onChange={setReceipt} />}
          {!gift && active === "card" && <p className="text-xs text-stone-500">ייווצר קישור תשלום ב-Grow עם אפשרויות הפריסה הקיימות. ההפעלה רק אחרי אישור התשלום.</p>}
          {!gift && active === "DEFERRED" && <p className="text-xs text-stone-500">ההפעלה מיידית ללא תשלום, עם סימון &quot;טרם שולם&quot; וחוב על שם הלקוח.</p>}
          {error && <Alert tone="error">{error}</Alert>}
          <button type="button" className="btn btn-primary w-full" disabled={busy || blocked} onClick={submit} data-testid="order-submit">
            {busy ? "שומר..." : gift ? "הענקת שעות במתנה" : active === "card" ? `יצירת קישור תשלום · ${shekel(final)}` : active === "DEFERRED" ? "הפעלה בתשלום דחוי" : "אישור קבלה והפעלה"}
          </button>
        </>
      )}
    </div>
  );
}
