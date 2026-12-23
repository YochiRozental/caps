"use client";

import { onTablistKeyDown, tabPanelProps, tabProps } from "@/components/a11y/tabs";
import { Sessions12Panel } from "@/components/shifts/sessions12-panel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Alert, EmptyState, Loading, SectionTitle } from "@/components/ui";
import { Dialog, ToneBadge, jerusalemTime } from "@/components/shifts/bits";
import { WindowsTab } from "@/components/shifts/windows-tab";
import { todayIsoDate } from "@/lib/slots";
import { maxStartDate, parseIso, weekdayOf } from "@/lib/shifts/calendar";
import { windowLabelOf, windowPriceFor, type ShiftWindowDef } from "@/lib/shifts/windows";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import { parseReturnPaymentId } from "@/lib/payments/embedded-checkout";
import { PaymentLink } from "@/components/shifts/payment-link";
import { SortableTh } from "@/components/table-filter";
import { nextSort, type Sort } from "@/lib/table-filters";
import { shiftPaymentState } from "@/lib/admin/payment-state";
import type { CustomerRef } from "@/components/admin/shared";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import {
  CHARGE_STATUS_TEXT,
  OCCURRENCE_STATUS_TEXT,
  REQUEST_KIND_TEXT,
  RUN_STATUS_TEXT,
  RUN_TRIGGER_TEXT,
  maintenanceSummaryText,
  SHIFT_STATUS_TEXT,
  WEEKDAY_NAMES,
  dateLabel,
  failureText,
  minutesLabel,
  MAKEUP_STATE_TEXT,
  monthLabel,
  suspensionText,
  windowLabel,
} from "@/lib/shifts/labels";
import type { AdminShiftDetail, AdminShiftRow, MakeupView, ShiftRequestView } from "@/lib/shifts/views";

type Person = { id: string; name: string; email: string | null; phone: string | null };
type PendingRequest = ShiftRequestView & {
  user: Person;
  shift: { id: string; room: { key: string; name: string }; weekday: number; windowId: string; startDate: string; endDate: string; status: string };
};
type CronRunRow = { id: string; trigger: string; status: string; startedAt: string; summary: unknown };
interface Overview {
  requests: PendingRequest[];
  customers: Person[];
  runs: CronRunRow[];
  /** תשלום ססיה ב-Grow פעיל בסביבה: בלעדיו אין יצירה או חידוש */
  purchaseAvailable: boolean;
}

type Tab = "shifts" | "requests" | "windows" | "maintenance";

/** ניהול משמרות: המסך המרכזי (עם בקשות, משבצות ותחזוקה), ואותה רשימה בדיוק בכרטיס הלקוח (customer) */
export function AdminShifts({ customer, version: outerVersion = 0, onChanged }: { customer?: CustomerRef; version?: number; onChanged?: () => void }) {
  const [tab, setTab] = useState<Tab>("shifts");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [version, setVersion] = useState(0);

  const loadOverview = useCallback(async () => {
    const res = await api<Overview>(`/api/admin/shifts/overview`);
    if (res.ok) setOverview(res.data as Overview);
    else setNotice({ tone: "error", text: res.data.error ?? "שגיאה בטעינה" });
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת הנתונים מהשרת
    loadOverview();
  }, [loadOverview, version, outerVersion]);

  const refresh = () => {
    setVersion((v) => v + 1);
    onChanged?.();
  };
  const tell = (tone: "success" | "error", text: string) => setNotice({ tone, text });

  // חזרה מדף התשלום של Grow (?purchase=<paymentId>): התוצאה מוצגת לפי אימות השרת בלבד
  const returnId = parseReturnPaymentId(useSearchParams().get("purchase"));
  useEffect(() => {
    if (!returnId) return;
    api<{ outcome?: string }>("/api/admin/shifts/purchase", { body: { action: "verify", paymentId: returnId } }).then((res) => {
      if (!res.ok) return setNotice({ tone: "error", text: res.data.error ?? "לא ניתן לאמת את התשלום כרגע" });
      setNotice(purchaseOutcomeNotice((res.data as { outcome?: string }).outcome));
      window.history.replaceState(null, "", "/admin/shifts");
      setVersion((v) => v + 1);
    });
  }, [returnId]);

  const tabs: { id: Tab; label: string }[] = [
    { id: "shifts", label: "משמרות" },
    { id: "requests", label: `בקשות${overview && overview.requests.length ? ` (${overview.requests.length})` : ""}` },
    { id: "windows", label: "משבצות ומחירים" },
    { id: "maintenance", label: "תחזוקת ססיות" },
  ];

  return (
    <div className="space-y-6">
      {!customer && <div role="tablist" aria-label="ניהול משמרות" className="flex gap-1 overflow-x-auto" onKeyDown={(e) => onTablistKeyDown(e, "ashift", tabs.map((x) => x.id), tab, (id) => setTab(id as typeof tab))}>
        {tabs.map((t) => (
          <button
            key={t.id}
            {...tabProps("ashift", t.id, tab === t.id)}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap ${tab === t.id ? "bg-brand-600 text-white" : "bg-cream-100 text-stone-600"}`}
          >
            {t.label}
          </button>
        ))}
      </div>}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <div {...(customer ? {} : tabPanelProps("ashift", tab))}>
      {!overview ? (
        <Loading />
      ) : (
        <>
          {tab === "shifts" && (
            <ShiftsTab
              version={version + outerVersion}
              onChanged={refresh}
              tell={tell}
              customer={customer}
              eligible={customer ? (customer.status === "APPROVED" ? [{ id: customer.id, name: customer.name, email: null, phone: null }] : []) : overview.customers}
              requests={overview.requests}
              purchaseAvailable={overview.purchaseAvailable}
            />
          )}
          {tab === "requests" && <RequestsTab requests={overview.requests} onChanged={refresh} tell={tell} />}
          {tab === "windows" && <WindowsTab onChanged={refresh} tell={tell} />}
          {tab === "maintenance" && <MaintenanceTab runs={overview.runs} onChanged={refresh} tell={tell} />}
        </>
      )}
      </div>
    </div>
  );
}

type Tell = (tone: "success" | "error", text: string) => void;

function purchaseOutcomeNotice(outcome: string | undefined): { tone: "success" | "error"; text: string } {
  if (outcome === "SHIFT_ACTIVATED" || outcome === "ALREADY_ACTIVATED") return { tone: "success", text: "התשלום אומת והססיה פעילה" };
  if (outcome === "PENDING") return { tone: "error", text: "התשלום טרם אושר. הססיה ממתינה לתשלום" };
  if (outcome === "PAYMENT_REVIEW") return { tone: "error", text: "התשלום התקבל אך הססיה לא הופעלה. יש לבדוק בתור הבירור ולהחזיר לפי הצורך" };
  return { tone: "error", text: "התשלום לא הושלם והססיה לא הופעלה" };
}

/** ססיה שממתינה לתשלום: המשך לדף התשלום הקיים, אימות מול Grow או ביטול. אין סימון ידני כשולם */
function PendingPurchase({ shiftId, onChanged, tell }: { shiftId: string; onChanged: () => void; tell: Tell }) {
  const [link, setLink] = useState<{ checkoutUrl: string | null; holdExpiresAt: string } | null>(null);
  const { busy, run } = useSingleFlight();
  useEffect(() => {
    let cancelled = false;
    api<{ open: { checkoutUrl: string | null; holdExpiresAt: string } | null }>(`/api/admin/shifts/purchase?shiftId=${shiftId}`).then((res) => {
      if (!cancelled && res.ok) setLink((res.data as { open: { checkoutUrl: string | null; holdExpiresAt: string } | null }).open);
    });
    return () => {
      cancelled = true;
    };
  }, [shiftId]);

  async function act(action: "verify" | "cancel") {
    await run(async () => {
      const res = await api<{ outcome?: string; cancelled?: boolean }>("/api/admin/shifts/purchase", { body: { action, shiftId } });
      if (!res.ok) return tell("error", res.data.error ?? "הפעולה נכשלה");
      if (action === "cancel" && res.data.cancelled) tell("success", "הרכישה בוטלה והמשבצות שוחררו");
      else {
        const n = purchaseOutcomeNotice(res.data.outcome);
        tell(n.tone, n.text);
      }
      onChanged();
    });
  }

  return (
    <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 p-3 space-y-2" data-testid="pending-purchase">
      <p>
        ממתינה לתשלום בעסקה אחת ב-Grow.
        {link && ` המשבצות שמורות עד ${jerusalemTime(link.holdExpiresAt)}.`}
      </p>
      {link?.checkoutUrl && <PaymentLink url={link.checkoutUrl} />}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act("verify")}>
          בדיקת מצב התשלום
        </button>
        <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act("cancel")}>
          ביטול הרכישה
        </button>
      </div>
    </div>
  );
}

/** שעה חלופית של מפגש שבוטל: יתרה, תוקף, ושיבוץ/ויתור. השיבוץ גורע מהיתרה (אין ניצול כפול); אין השפעה על התשלום */
function MakeupRow({ makeup, busy, onWaive, onSchedule }: { makeup: MakeupView; busy: boolean; onWaive: () => void; onSchedule: (body: { roomKey: string; startTime: string; endTime: string }) => void }) {
  const [open, setOpen] = useState(false);
  const [roomKey, setRoomKey] = useState<string>("ROOM3");
  const [date, setDate] = useState(todayIsoDate());
  const [time, setTime] = useState("10:00");
  const [minutes, setMinutes] = useState(Math.min(60, makeup.minutesRemaining || 60));
  const durations = Array.from({ length: Math.floor(makeup.minutesRemaining / 15) }, (_, i) => (i + 1) * 15);
  const start = new Date(`${date}T${time}:00`);
  return (
    <span className="block mt-1 text-right" data-testid="makeup-row">
      שעה חלופית: {MAKEUP_STATE_TEXT[makeup.state] ?? makeup.state} · {minutesLabel(makeup.minutesRemaining)} מתוך {minutesLabel(makeup.minutesTotal)}
      {makeup.expiresAt && makeup.state === "OPEN" ? ` · עד ${dateLabel(makeup.expiresAt.slice(0, 10))}` : ""}
      {makeup.note ? ` · ${makeup.note}` : ""}
      {makeup.state === "OPEN" && (
        <span className="flex flex-wrap gap-1 mt-1 justify-end">
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setOpen((v) => !v)}>
            שיבוץ שעה חלופית
          </button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={onWaive}>
            ויתור על היתרה
          </button>
        </span>
      )}
      {open && makeup.state === "OPEN" && (
        <span className="flex flex-wrap gap-2 items-end mt-2 justify-end">
          <select aria-label="חדר" className="field" value={roomKey} onChange={(e) => setRoomKey(e.target.value)}>
            {ROOM_KEYS.map((k) => (
              <option key={k} value={k}>{ROOM_LABELS[k]}</option>
            ))}
          </select>
          <input aria-label="תאריך" type="date" className="field" value={date} min={todayIsoDate()} onChange={(e) => setDate(e.target.value)} />
          <input aria-label="שעה" type="time" step={900} dir="ltr" className="field" value={time} onChange={(e) => setTime(e.target.value)} />
          <select aria-label="משך" className="field" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
            {durations.map((d) => (
              <option key={d} value={d}>{minutesLabel(d)}</option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy || Number.isNaN(start.getTime())}
            onClick={() => onSchedule({ roomKey, startTime: start.toISOString(), endTime: new Date(start.getTime() + minutes * 60_000).toISOString() })}
          >
            אישור שיבוץ
          </button>
        </span>
      )}
    </span>
  );
}

/** יתרה מהסדר התשלומים הקודם: תיעוד תשלום שהתקבל: סכום, תאריך, אסמכתה ואישור מפורש. השרת בודק שוב הכול ולא מסמן שולם בלי אישור */
function ManualPaymentForm({ amountAgorot, busy, onSubmit }: { amountAgorot: number; busy: boolean; onSubmit: (body: { amountAgorot: number; paidOn: string; reference?: string; confirm: boolean }) => void }) {
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(String(amountAgorot / 100));
  const [paidOn, setPaidOn] = useState(todayIsoDate());
  const [reference, setReference] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  if (!open) {
    return (
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(true)}>
        תיעוד תשלום ידני
      </button>
    );
  }
  return (
    <div className="rounded-xl bg-cream-50 ring-1 ring-cream-200 p-3 space-y-2" data-testid="manual-payment-form">
      <div className="grid sm:grid-cols-3 gap-2">
        <label className="block">
          <span className="field-label">סכום שהתקבל (₪)</span>
          <input type="number" min={0} step="0.01" dir="ltr" className="field" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </label>
        <label className="block">
          <span className="field-label">תאריך קבלה</span>
          <input type="date" className="field" value={paidOn} max={todayIsoDate()} onChange={(e) => setPaidOn(e.target.value)} />
        </label>
        <label className="block">
          <span className="field-label">אסמכתה (לא חובה)</span>
          <input className="field" maxLength={200} value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
        אני מאשר/ת שהתשלום התקבל בפועל
      </label>
      <div className="flex gap-2">
        <button
          type="button"
          className="btn btn-primary btn-sm"
          disabled={busy || !confirmed || !paidOn || !Number.isFinite(Number(amount))}
          onClick={() => onSubmit({ amountAgorot: Math.round(Number(amount) * 100), paidOn, reference: reference || undefined, confirm: confirmed })}
        >
          סימון כשולם
        </button>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)}>
          ביטול
        </button>
      </div>
    </div>
  );
}

/** פתיחת ססיה עבור לקוח ע"י מנהל, בעסקה אחת ב-Grow. אותן בדיקות התנגשות, שעות פעילות וזכאות כמו ברכישה באתר (נאכף בשרת) */
function CreateShiftDialog({ customers, onClose, onCreated, onError }: { customers: Person[]; onClose: () => void; onCreated: () => void; onError: (t: string) => void }) {
  const [started, setStarted] = useState<{ checkoutUrl?: string; totalAgorot: number; holdExpiresAt: string } | null>(null);
  const [windows, setWindows] = useState<ShiftWindowDef[] | null>(null);
  const [userId, setUserId] = useState(customers[0]?.id ?? "");
  const [roomKey, setRoomKey] = useState<string>("ROOM3");
  const [windowId, setWindowId] = useState("");
  const [startDate, setStartDate] = useState(todayIsoDate());
  // היום בשבוע נגזר מתאריך ההתחלה (המפגש הראשון) ומוצג לקריאה בלבד. השרת מחשב אותו שוב ואינו סומך על הדפדפן
  const weekday = parseIso(startDate) ? weekdayOf(startDate) : null;
  const dayLabel = weekday === null ? null : weekday === 6 ? null : WEEKDAY_NAMES[weekday];
  const dayError = !parseIso(startDate) ? "יש לבחור תאריך התחלה" : weekday === 6 ? "אין משמרות בשבת: יש לבחור יום אחר" : null;
  const [error, setError] = useState<string | null>(null);
  const clientKey = useRef(globalThis.crypto.randomUUID().replace(/-/g, ""));
  const { busy, run } = useSingleFlight();

  useEffect(() => {
    api<{ windows: ShiftWindowDef[] }>("/api/admin/shifts/windows").then((res) => {
      if (!res.ok) return;
      const active = (res.data as { windows: ShiftWindowDef[] }).windows.filter((w) => w.active);
      setWindows(active);
      setWindowId((cur) => cur || active[0]?.id || "");
    });
  }, []);

  async function submit() {
    await run(async () => {
      setError(null);
      const res = await api<{ checkoutUrl?: string; totalAgorot: number; holdExpiresAt: string }>("/api/admin/shifts", { body: { userId, roomKey, windowId, startDate, clientKey: clientKey.current } });
      if (res.ok) {
        setStarted(res.data as { checkoutUrl?: string; totalAgorot: number; holdExpiresAt: string });
        onCreated();
      } else {
        const message = res.data.error ?? "לא ניתן ליצור את הססיה";
        setError(message);
        onError(message);
        if (res.status !== 0) clientKey.current = globalThis.crypto.randomUUID().replace(/-/g, "");
      }
    });
  }

  return (
    <Dialog title="שיבוץ משמרת ידני" labelId="create-shift" onClose={onClose}>
      {started ? (
        <div className="space-y-3 text-sm" data-testid="created-purchase">
          <p>
            הססיה נשמרה וממתינה לתשלום של <strong>{shekel(started.totalAgorot)}</strong> בעסקה אחת. המשבצות שמורות עד {jerusalemTime(started.holdExpiresAt)}, והססיה תופעל רק אחרי אישור התשלום.
          </p>
          {started.checkoutUrl && <PaymentLink url={started.checkoutUrl} />}
          <p className="text-stone-500">הלקוח יכול לשלם גם מהחשבון שלו, בעמוד הססיות.</p>
          <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              סגירה
            </button>
          </div>
        </div>
      ) : customers.length === 0 ? (
        <p className="text-sm text-stone-600">אין לקוחות מאושרים.</p>
      ) : !windows ? (
        <Loading />
      ) : (
        <div className="space-y-3 text-sm">
          <div>
            <label className="field-label" htmlFor="cs-user">לקוח</label>
            <select id="cs-user" className="field" value={userId} onChange={(e) => setUserId(e.target.value)}>
              {customers.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="field-label" htmlFor="cs-room">חדר</label>
              <select id="cs-room" className="field" value={roomKey} onChange={(e) => setRoomKey(e.target.value)}>
                {ROOM_KEYS.map((k) => (
                  <option key={k} value={k}>{ROOM_LABELS[k]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="cs-window">משבצת</label>
              <select id="cs-window" className="field" value={windowId} onChange={(e) => setWindowId(e.target.value)}>
                {windows.map((w) => (
                  <option key={w.id} value={w.id}>{windowLabelOf(w)} · {shekel(windowPriceFor(w, roomKey) * 3)}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label" htmlFor="cs-start">תאריך התחלה</label>
              <input id="cs-start" type="date" className="field" value={startDate} min={todayIsoDate()} max={maxStartDate(todayIsoDate())} onChange={(e) => setStartDate(e.target.value)} />
            </div>
            <div>
              <span className="field-label" id="cs-day-label">יום בשבוע</span>
              <p className="field bg-cream-50 text-stone-700" aria-labelledby="cs-day-label" aria-live="polite" data-testid="cs-day">
                {dayLabel ? `יום ${dayLabel}` : "—"}
              </p>
              <p className="text-xs text-stone-500 mt-1">נגזר מתאריך ההתחלה, שהוא המפגש הראשון</p>
            </div>
          </div>
          <p className="text-xs text-stone-500">תשלום בעסקה אחת ב-Grow על מלוא הסכום ל-12 מפגשים (הפריסה לתשלומים נעשית בדף התשלום). אין חיובים עתידיים.</p>
          {dayError && startDate && <Alert tone="error">{dayError}</Alert>}
          {error && <Alert tone="error">{error}</Alert>}
          <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
              חזרה
            </button>
            <button type="button" className="btn btn-primary" disabled={busy || !userId || !windowId || !!dayError} onClick={submit}>
              {busy ? "יוצר..." : "יצירת קישור תשלום"}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

// ───────────────────────────── משמרות ─────────────────────────────

const PERIODS = [
  { value: "", label: "הכול" },
  { value: "CURRENT", label: "בתקופה הנוכחית" },
  { value: "UPCOMING", label: "עתידיות" },
  { value: "PAST", label: "היסטוריה" },
];

const SORT_VALUE: Record<string, (r: AdminShiftRow) => string> = {
  userName: (r) => r.user.name,
  room: (r) => r.room.name,
  weekday: (r) => `${r.weekday} ${r.windowId}`,
  startDate: (r) => r.startDate,
  status: (r) => SHIFT_STATUS_TEXT[r.status]?.label ?? r.status,
};

function ShiftsTab({ version, onChanged, tell, customer, eligible, requests, purchaseAvailable }: { version: number; onChanged: () => void; tell: Tell; customer?: CustomerRef; eligible: Person[]; requests: PendingRequest[]; purchaseAvailable: boolean }) {
  const [period, setPeriod] = useState("");
  const [sort, setSort] = useState<Sort | null>(null);
  const sortState = { sort, toggleSort: (key: string) => setSort((cur) => nextSort(cur, key)) };
  const customerId = customer?.id;
  const [creating, setCreating] = useState(false);
  const searchParams = useSearchParams();
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [roomKey, setRoomKey] = useState("");
  const [weekday, setWeekday] = useState("");
  const [rows, setRows] = useState<AdminShiftRow[] | null>(null);
  const [openId, setOpenId] = useState<string | null>(searchParams.get("open"));

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (status) params.set("status", status);
    if (roomKey) params.set("roomKey", roomKey);
    if (weekday) params.set("weekday", weekday);
    if (customerId) params.set("userId", customerId);
    const t = setTimeout(async () => {
      const res = await api<{ shifts: AdminShiftRow[] }>(`/api/admin/shifts?${params}`);
      if (!cancelled && res.ok) setRows((res.data as { shifts: AdminShiftRow[] }).shifts);
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q, status, roomKey, weekday, version, customerId]);

  const today = todayIsoDate();
  const inPeriod = (r: AdminShiftRow) =>
    period === "UPCOMING" ? r.startDate > today : period === "PAST" ? r.endDate < today : period === "CURRENT" ? r.startDate <= today && r.endDate >= today : true;
  const shown = rows?.filter(inPeriod) ?? null;
  if (shown && sort && SORT_VALUE[sort.key]) {
    const value = SORT_VALUE[sort.key];
    const sign = sort.dir === "asc" ? 1 : -1;
    shown.sort((a, b) => value(a).localeCompare(value(b), "he") * sign);
  }

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-end gap-3">
        {!purchaseAvailable && <p className="text-sm text-stone-500">תשלום ססיה ב-Grow אינו פעיל בסביבה זו, ולכן אין יצירה או חידוש.</p>}
        {customer && customer.status !== "APPROVED" && <p className="text-sm text-stone-500">שיבוץ ידני אפשרי רק ללקוח מאושר.</p>}
        <button type="button" className="btn btn-primary btn-sm" disabled={!purchaseAvailable || (!!customer && customer.status !== "APPROVED")} onClick={() => setCreating(true)}>
          שיבוץ משמרת ידני
        </button>
      </div>
      <div className="flex flex-wrap gap-2" role="group" aria-label="תצוגות מהירות">
        {PERIODS.map((x) => (
          <button key={x.label} type="button" aria-pressed={period === x.value} onClick={() => setPeriod(x.value)} className={`px-3.5 py-1.5 rounded-xl text-sm font-semibold ${period === x.value ? "bg-brand-600 text-white" : "bg-cream-100 text-stone-600"}`}>
            {x.label}
          </button>
        ))}
        {shown && <span className="text-xs text-stone-500 self-center" role="status">{shown.length} תוצאות</span>}
      </div>
      <div className="card p-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {!customer && <input aria-label="חיפוש לקוח" className="field" placeholder="שם, אימייל או טלפון" value={q} onChange={(e) => setQ(e.target.value)} />}
        <select aria-label="סטטוס" className="field" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">כל הסטטוסים</option>
          {Object.entries(SHIFT_STATUS_TEXT).map(([k, v]) => (
            <option key={k} value={k}>{v.label}</option>
          ))}
        </select>
        <select aria-label="חדר" className="field" value={roomKey} onChange={(e) => setRoomKey(e.target.value)}>
          <option value="">כל החדרים</option>
          {ROOM_KEYS.map((k) => (
            <option key={k} value={k}>{ROOM_LABELS[k]}</option>
          ))}
        </select>
        <select aria-label="יום" className="field" value={weekday} onChange={(e) => setWeekday(e.target.value)}>
          <option value="">כל הימים</option>
          {WEEKDAY_NAMES.map((n, i) => (
            <option key={n} value={i}>{n}</option>
          ))}
        </select>
      </div>
      {!shown ? (
        <Loading />
      ) : shown.length === 0 ? (
        <EmptyState icon="calendar">אין משמרות תואמות.</EmptyState>
      ) : (
        <div className="card overflow-x-auto">
          <table className="table-base" data-testid="admin-shifts-table">
            <thead>
              <tr>
                {!customer && <SortableTh label="לקוח" sortKey="userName" state={sortState} />}
                <SortableTh label="חדר" sortKey="room" state={sortState} />
                <SortableTh label="יום ומשבצת" sortKey="weekday" state={sortState} />
                <SortableTh label="תקופה" sortKey="startDate" state={sortState} />
                <SortableTh label="מצב" sortKey="status" state={sortState} />
                <th scope="col">תשלום</th>
                <th scope="col">דורש טיפול</th>
                <th scope="col">פעולות</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const pay = shiftPaymentState(r);
                const st = SHIFT_STATUS_TEXT[r.status] ?? { label: r.status, tone: "neutral" as const };
                return (
                  <tr key={r.id} className="cursor-pointer hover:bg-cream-50" onClick={() => setOpenId(r.id)}>
                    {!customer && (
                      <td>
                        <button type="button" className="font-semibold text-brand-700 underline" onClick={() => setOpenId(r.id)}>
                          {r.user.name}
                        </button>
                        <span className="block text-xs text-stone-500">{r.user.email ?? r.user.phone}</span>
                      </td>
                    )}
                    <td>{r.room.name}</td>
                    <td>
                      {WEEKDAY_NAMES[r.weekday]} · {windowLabel(r.windowId)}
                    </td>
                    <td className="tabular-nums text-xs">
                      {dateLabel(r.startDate)} – {dateLabel(r.endDate)}
                    </td>
                    <td>
                      <ToneBadge tone={st.tone}>{st.label}</ToneBadge>
                    </td>
                    <td>
                      <ToneBadge tone={pay.tone}>{pay.label}</ToneBadge>
                    </td>
                    <td className="text-xs space-x-1 space-x-reverse">
                      {r.unpaidCharges > 0 && <ToneBadge tone="bad">יתרה פתוחה מהסדר קודם</ToneBadge>}
                      {r.unknownCharges > 0 && <ToneBadge tone="pending">{r.unknownCharges} בבירור</ToneBadge>}
                      {r.hasOpenRequest && <ToneBadge tone="pending">בקשה פתוחה</ToneBadge>}
                      {r.makeupOwed > 0 && <ToneBadge tone="pending">{r.makeupOwed} שעות חלופיות</ToneBadge>}
                    </td>
                    <td>
                      <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpenId(r.id)}>
                        פרטים ופעולות
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {creating && (
        <CreateShiftDialog
          customers={eligible}
          onClose={() => setCreating(false)}
          onCreated={onChanged}
          onError={(text) => {
            tell("error", text);
            onChanged(); // ייתכן שנשמרה ססיה הממתינה לתשלום גם כשהפתיחה נכשלה
          }}
        />
      )}
      {openId && <ShiftDetailDialog id={openId} version={version} requests={requests.filter((r) => r.shift.id === openId)} onClose={() => setOpenId(null)} onChanged={onChanged} tell={tell} purchaseAvailable={purchaseAvailable} />}
    </section>
  );
}

function ShiftDetailDialog({ id, version, requests, onClose, onChanged, tell, purchaseAvailable }: { id: string; version: number; requests: PendingRequest[]; onClose: () => void; onChanged: () => void; tell: Tell; purchaseAvailable: boolean }) {
  const [deciding, setDeciding] = useState<PendingRequest | null>(null);
  const [shift, setShift] = useState<AdminShiftDetail | null>(null);
  const [reason, setReason] = useState("");
  const { busy, run } = useSingleFlight();

  useEffect(() => {
    let cancelled = false;
    api<AdminShiftDetail>(`/api/admin/shifts/${id}`).then((res) => {
      if (!cancelled && res.ok) setShift(res.data as AdminShiftDetail);
    });
    return () => {
      cancelled = true;
    };
  }, [id, version]);

  async function act(url: string, body: unknown, success: string) {
    await run(async () => {
      const res = await api<Record<string, unknown>>(url, { body });
      if (res.ok) {
        tell("success", success);
        onChanged();
      } else tell("error", res.data.error ?? "הפעולה נכשלה");
    });
  }

  return (
    <>
    <Dialog title="פרטי משמרת" labelId="shift-detail" onClose={onClose}>
      {!shift ? (
        <Loading />
      ) : (
        <div className="space-y-4 text-sm">
          <p>
            <strong>{shift.user.name}</strong> · {shift.room.name} · יום {WEEKDAY_NAMES[shift.weekday]} · {windowLabel(shift.windowId)}
            <span className="block text-stone-500">
              {dateLabel(shift.startDate)} – {dateLabel(shift.endDate)} · {shift.sessions ? `${shekel(shift.monthlyPriceAgorot)} לכל 4 מפגשים (סה"כ ${shekel(shift.totalAgorot)} ל-12 מפגשים)` : shift.monthlyPriceAgorot > 0 ? `${shekel(shift.totalAgorot)} לתקופה כולה` : `${shekel(shift.occurrencePriceAgorot)} למופע`} · {SHIFT_STATUS_TEXT[shift.status]?.label ?? shift.status}
            </span>
          </p>
          {requests.map((r) => (
            <div key={r.id} className="rounded-xl bg-bronze-50 ring-1 ring-bronze-200 p-3 flex flex-wrap items-center justify-between gap-2">
              <span>בקשה פתוחה: {REQUEST_KIND_TEXT[r.kind]}{r.reason ? ` · ${r.reason}` : ""}</span>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setDeciding(r)}>
                טיפול בבקשה
              </button>
            </div>
          ))}
          {shift.status === "SUSPENDED" && <Alert tone="error">מושעית: {suspensionText(shift.suspensionReason)}</Alert>}
          {shift.sessions ? (
            <Sessions12Panel sessions={shift.sessions} admin shiftId={shift.id} onChanged={onChanged} tell={tell} showPayments={!shift.onlinePurchase} canRenew={purchaseAvailable && shift.status !== "PENDING" && shift.status !== "CANCELLED"} />
          ) : (
            <p className="text-xs text-stone-500">ססיה במודל הישן (שלושה חודשים) עד להמרה למודל 12 המפגשים.</p>
          )}

          {shift.onlinePurchase ? (
            shift.status === "PENDING" ? (
              <PendingPurchase shiftId={shift.id} onChanged={onChanged} tell={tell} />
            ) : (
              <p className="text-xs text-stone-500">תשלום בעסקה אחת ב-Grow.</p>
            )
          ) : (
            shift.charges.length > 0 && (
              <div>
                <h3 className="font-semibold mb-1">תשלומים מהסדר קודם</h3>
                <ul className="divide-y divide-cream-100">
                  {shift.charges.map((c) => {
                    const cs = CHARGE_STATUS_TEXT[c.status] ?? { label: c.status, tone: "neutral" as const };
                    return (
                      <li key={c.id} className="py-2 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span>
                            {c.dueDate ? dateLabel(c.dueDate) : monthLabel(c.month)} · <strong>{shekel(c.amountAgorot)}</strong>
                          </span>
                          <ToneBadge tone={cs.tone}>{cs.label}</ToneBadge>
                        </div>
                        {c.failureCode && <p className="text-xs text-red-600">סיבה: {failureText(c.failureCode)}</p>}
                        {c.refundedAgorot > 0 && <p className="text-xs text-brand-700">הוחזרו {shekel(c.refundedAgorot)}</p>}
                        {c.note && <p className="text-xs text-stone-500">{c.note}</p>}
                        {c.manual && (
                          <p className="text-xs text-stone-500">
                            תשלום ידני: התקבל ב-{dateLabel(c.manual.paidOn)}
                            {c.manual.reference ? ` · אסמכתה: ${c.manual.reference}` : ""}
                          </p>
                        )}
                        {(c.status === "PENDING" || c.status === "FAILED") && (
                          <ManualPaymentForm
                            amountAgorot={c.amountAgorot}
                            busy={busy}
                            onSubmit={(body) => act(`/api/admin/shifts/charges/${c.id}`, { action: "manual-payment", ...body }, "התשלום תועד וסומן כשולם")}
                          />
                        )}
                        {c.status === "UNKNOWN" && (
                          <div className="flex flex-wrap gap-2">
                            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(`/api/admin/shifts/charges/${c.id}`, { action: "resolve-paid", note: reason || undefined }, "סומן כשולם")}>
                              אומת אצל הספק: חויב
                            </button>
                            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(`/api/admin/shifts/charges/${c.id}`, { action: "resolve-not-charged", note: reason || undefined }, "סומן כלא חויב")}>
                              אומת אצל הספק: לא חויב
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )
          )}

          <details>
            <summary className="cursor-pointer font-semibold">מופעים ({shift.occurrences.length})</summary>
            <ul className="mt-2 divide-y divide-cream-100 tabular-nums text-xs">
              {shift.occurrences.map((o) => (
                <li key={o.id} className="py-1 flex justify-between gap-2">
                  <span>
                    {dateLabel(o.date)} · {jerusalemTime(o.startTime)}–{jerusalemTime(o.endTime)}
                  </span>
                  <span>
                    {OCCURRENCE_STATUS_TEXT[o.status] ?? o.status}
                    {o.refundedAgorot > 0 && ` · הוחזר ${shekel(o.refundedAgorot)}`}
                    {shift.makeups.find((m) => m.occurrenceId === o.id) && (
                      <MakeupRow
                        makeup={shift.makeups.find((m) => m.occurrenceId === o.id)!}
                        busy={busy}
                        onWaive={() => act(`/api/admin/shifts/occurrences/${o.id}/makeup`, { action: "waive", note: reason || undefined }, "בוצע ויתור על השעה החלופית")}
                        onSchedule={(body) => act(`/api/admin/shifts/occurrences/${o.id}/makeup`, { action: "schedule", ...body }, "השעה החלופית שובצה ונגרעה מהיתרה")}
                      />
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </details>

          {(shift.status === "ACTIVE" || shift.status === "SUSPENDED") && (
            <div className="space-y-2 border-t border-cream-200 pt-3">
              <label className="field-label" htmlFor="sd-note">הערה / סיבה (לא חובה)</label>
              <input id="sd-note" className="field" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
              <div className="flex flex-wrap gap-2">
                {shift.status === "ACTIVE" && (
                  <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => act(`/api/admin/shifts/${id}/suspend`, { reason }, "המשמרת הושעתה")}>
                    השעיה
                  </button>
                )}
                {shift.status === "SUSPENDED" && (
                  <>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act(`/api/admin/shifts/${id}/resume`, {}, "הססיה הופעלה מחדש")}>
                      הפעלה מחדש
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
          <div className="flex justify-end">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              סגירה
            </button>
          </div>
        </div>
      )}
    </Dialog>
    {deciding && (
      <DecideDialog
        request={deciding}
        onClose={() => setDeciding(null)}
        onDone={(text) => {
          setDeciding(null);
          tell("success", text);
          onChanged();
        }}
        onError={(text) => tell("error", text)}
      />
    )}
    </>
  );
}

// ───────────────────────────── בקשות ─────────────────────────────

function RequestsTab({ requests, onChanged, tell }: { requests: PendingRequest[]; onChanged: () => void; tell: Tell }) {
  const [active, setActive] = useState<PendingRequest | null>(null);
  return (
    <section className="space-y-4">
      <SectionTitle hint="שינוי או ביטול נכנסים לתוקף רק לאחר אישור">בקשות ממתינות</SectionTitle>
      {requests.length === 0 ? (
        <EmptyState icon="list">אין בקשות ממתינות.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {requests.map((r) => (
            <li key={r.id} className="card p-4 flex flex-wrap items-center justify-between gap-3" data-testid="pending-request">
              <div className="text-sm">
                <p className="font-semibold">
                  {r.user.name} · {REQUEST_KIND_TEXT[r.kind]}
                </p>
                <p className="text-stone-500">
                  {r.shift.room.name} · {WEEKDAY_NAMES[r.shift.weekday]} · {windowLabel(r.shift.windowId)}
                </p>
                {r.kind === "CHANGE" && (
                  <p className="text-stone-600">
                    מבוקש: {r.proposedRoomKey ? ROOM_LABELS[r.proposedRoomKey as keyof typeof ROOM_LABELS] ?? r.proposedRoomKey : "אותו חדר"} ·{" "}
                    {r.proposedWeekday !== null ? WEEKDAY_NAMES[r.proposedWeekday] : "אותו יום"} · {r.proposedWindowId ? windowLabel(r.proposedWindowId) : "אותה משבצת"}
                  </p>
                )}
                {r.reason && <p className="text-stone-500">סיבה: {r.reason}</p>}
                {r.requestedFrom && <p className="text-stone-500">החל מ-{dateLabel(r.requestedFrom)}</p>}
              </div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setActive(r)}>
                טיפול בבקשה
              </button>
            </li>
          ))}
        </ul>
      )}
      {active && (
        <DecideDialog
          request={active}
          onClose={() => setActive(null)}
          onDone={(text) => {
            setActive(null);
            tell("success", text);
            onChanged();
          }}
          onError={(text) => tell("error", text)}
        />
      )}
    </section>
  );
}

function DecideDialog({ request, onClose, onDone, onError }: { request: PendingRequest; onClose: () => void; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [note, setNote] = useState("");
  const [from, setFrom] = useState(request.requestedFrom ?? "");
  const [refund, setRefund] = useState(false);
  const { busy, run } = useSingleFlight();

  async function decide(decision: "APPROVE" | "REJECT") {
    await run(async () => {
      const res = await api(`/api/admin/shifts/requests/${request.id}`, { body: { decision, note: note || undefined, effectiveFrom: from || undefined, refundCharged: refund } });
      if (res.ok) onDone(decision === "APPROVE" ? "הבקשה אושרה" : "הבקשה נדחתה");
      else onError(res.data.error ?? "הפעולה נכשלה");
    });
  }

  return (
    <Dialog title={`${REQUEST_KIND_TEXT[request.kind]} · ${request.user.name}`} labelId="decide" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <div>
          <label className="field-label" htmlFor="dc-from">תאריך כניסה לתוקף (ריק: התאריך שביקש הלקוח, או מחר)</label>
          <input id="dc-from" type="date" className="field" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} />
          להחזיר את מה ששולם עבור מפגשים שיוסרו
        </label>
        <div>
          <label className="field-label" htmlFor="dc-note">הערה ללקוח</label>
          <textarea id="dc-note" className="field" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <div className="flex flex-col-reverse sm:flex-row gap-2 sm:justify-end">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
            חזרה
          </button>
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => decide("REJECT")}>
            דחייה
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => decide("APPROVE")}>
            אישור
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// ───────────────────────────── תחזוקת ססיות וסגירת יום ─────────────────────────────

function MaintenanceTab({ runs, onChanged, tell }: { runs: CronRunRow[]; onChanged: () => void; tell: Tell }) {
  const { busy, run } = useSingleFlight();
  const [closeDate, setCloseDate] = useState("");
  const [closeNote, setCloseNote] = useState("");

  async function runMaintenance() {
    await run(async () => {
      const res = await api<{ outcome?: string; status?: string; summary?: unknown }>("/api/admin/shifts/maintenance", { body: {} });
      if (!res.ok) return tell("error", res.data.error ?? "התחזוקה נכשלה");
      if (res.data.outcome === "ALREADY_RUNNING") tell("success", "ריצה אחרת כבר פעילה");
      else tell(res.data.status === "SUCCEEDED" ? "success" : "error", `התחזוקה ${RUN_STATUS_TEXT[res.data.status ?? ""]?.label ?? "הסתיימה"}: ${maintenanceSummaryText(res.data.summary)}`);
      onChanged();
    });
  }

  async function closeDay() {
    await run(async () => {
      const res = await api<{ skipped?: number; creditedMinutes?: number }>("/api/admin/shifts/close-day", { body: { date: closeDate, note: closeNote || undefined } });
      if (res.ok) {
        const credited = res.data.creditedMinutes ? ` ניתנו ${minutesLabel(res.data.creditedMinutes)} חלופיות.` : "";
        tell("success", `היום נסגר. מפגשים שנדחו: ${res.data.skipped ?? 0}.${credited}`);
        onChanged();
      } else tell("error", res.data.error ?? "סגירת היום נכשלה");
    });
  }

  return (
    <section className="space-y-6">
      <div className="card p-5 space-y-3">
        <SectionTitle hint="התחזוקה רצה אוטומטית פעם ביום: מעדכנת ססיות שהסתיימו ומעניקה שעות חלופיות שטרם ניתנו. אינה גובה תשלום. אפשר להפעיל גם ידנית">תחזוקה אוטומטית</SectionTitle>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={runMaintenance}>
          {busy ? "רץ..." : "הפעלת תחזוקה עכשיו"}
        </button>
        {runs.length === 0 ? (
          <p className="text-sm text-stone-500">עדיין לא בוצעו ריצות.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="table-base" data-testid="maintenance-runs">
              <thead>
                <tr>
                  <th scope="col">מועד</th>
                  <th scope="col">הפעלה</th>
                  <th scope="col">מצב</th>
                  <th scope="col">סיכום</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const st = RUN_STATUS_TEXT[r.status] ?? { label: r.status, tone: "neutral" as const };
                  return (
                    <tr key={r.id}>
                      <td className="tabular-nums text-xs">{new Date(r.startedAt).toLocaleString("he-IL", { timeZone: "Asia/Jerusalem" })}</td>
                      <td>{RUN_TRIGGER_TEXT[r.trigger] ?? r.trigger}</td>
                      <td>
                        <ToneBadge tone={st.tone}>{st.label}</ToneBadge>
                      </td>
                      <td className="text-xs">{maintenanceSummaryText(r.summary)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card p-5 space-y-3">
        <SectionTitle hint="ססיה של 12 מפגשים: המפגש נדחה והססיה מוארכת. ססיה מהמודל הקודם: ניתנת שעה חלופית. אין החזר ואין שינוי במחיר">סגירת יום</SectionTitle>
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="field-label" htmlFor="cd-date">תאריך</label>
            <input id="cd-date" type="date" className="field" value={closeDate} onChange={(e) => setCloseDate(e.target.value)} />
          </div>
          <div>
            <label className="field-label" htmlFor="cd-note">הערה</label>
            <input id="cd-note" className="field" maxLength={200} value={closeNote} onChange={(e) => setCloseNote(e.target.value)} />
          </div>
        </div>
        <button type="button" className="btn btn-secondary" disabled={busy || !closeDate} onClick={closeDay}>
          סגירת היום
        </button>
      </div>
    </section>
  );
}
