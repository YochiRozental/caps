"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import type { RoomKey } from "@/generated/prisma/client";
import { Alert, EmptyState, Icon, Loading, ROOM_ACCENTS } from "@/components/ui";
import { Pager, SortableTh, TableFilterBar, useTableFilters } from "@/components/table-filter";
import { buildListParams, clampPage, type Filter, type FilterField } from "@/lib/table-filters";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { api, shekel, usePaymentsGate } from "@/lib/payments/client";
import { AdminCheckout } from "@/components/payments/admin-checkout";
import { ManualOrderDialog } from "@/components/admin/manual-order-dialog";
import { renderMessage } from "@/lib/booking-messages";
import { ToneBadge, Dialog } from "@/components/shifts/bits";
import { DebtDialog, ExceptionDialog, RefundDialog, type DebtView, type ExceptionRow } from "@/components/finance/finance-actions";
import { BOOKING_ACTION_LABEL, BookingPolicyDialog, availableBookingActions, type PolicyAppointment } from "@/components/finance/policy-actions";
import { QuickViews, type CustomerRef, type Tell } from "@/components/admin/shared";
import { bookingPaymentState } from "@/lib/admin/payment-state";
import { isRetroactive } from "@/lib/retroactive";

type Appointment = Omit<PolicyAppointment, "room"> & {
  id: string;
  notes: string | null;
  source: "WEB" | "IVR" | "ADMIN" | "SHIFT";
  room: { key: RoomKey; name: string };
  user: { id: string; name: string; email: string | null; phone: string | null };
  holdExpiresAt: string | null;
  createdAt: string;
  paidCashAgorot: number;
  shiftId: string | null;
  hasSucceededPayment: boolean;
  refunds: { status: string }[];
  refundable: { paymentId: string; maxAgorot: number } | null;
  debts: DebtView[];
  refundException: ExceptionRow | null;
};

const SOURCE_LABEL: Record<Appointment["source"], string> = { WEB: "אתר", ADMIN: "ניהול", SHIFT: "משמרת", IVR: "IVR" };

const FILTER_FIELDS: FilterField[] = [
  { key: "startTime", label: "תאריך ההזמנה", type: "date" },
  { key: "when", label: "מועד", type: "select", options: [{ value: "UPCOMING", label: "עתידית" }, { value: "NOW", label: "מתקיימת כעת" }, { value: "PAST", label: "היסטורית" }] },
  { key: "room", label: "חדר", type: "select", options: ROOM_KEYS.map((key) => ({ value: key, label: ROOM_LABELS[key] })) },
  { key: "status", label: "סטטוס", type: "select", options: [{ value: "CONFIRMED", label: "מאושר" }, { value: "PENDING_PAYMENT", label: "ממתינה לתשלום" }, { value: "CANCELLED", label: "מבוטל" }] },
  { key: "paymentStatus", label: "תשלום", type: "select", options: [{ value: "PAID", label: "שולם" }, { value: "DEBT", label: "חוב (תשלום דחוי)" }, { value: "REFUNDED", label: "הוחזר" }, { value: "UNPAID", label: "לא שולם" }, { value: "NOT_REQUIRED", label: "ללא תשלום באתר" }] },
  { key: "source", label: "מקור", type: "select", options: Object.entries(SOURCE_LABEL).map(([value, label]) => ({ value, label })) },
  { key: "userName", label: "שם לקוח", type: "text" },
  { key: "userEmail", label: "אימייל לקוח", type: "text", nullable: true },
  { key: "userPhone", label: "טלפון לקוח", type: "text", nullable: true },
  { key: "notes", label: "הערות", type: "text", nullable: true },
  { key: "createdAt", label: "תאריך יצירה", type: "date" },
];

function quickViews(): { label: string; filters: Record<string, Filter> }[] {
  const today = jerusalemTodayIso();
  return [
    { label: "הכול", filters: {} },
    { label: "היום", filters: { startTime: { key: "startTime", op: "between", value: today, value2: today } } },
    { label: "עתידיות", filters: { when: { key: "when", op: "in", values: ["UPCOMING", "NOW"] } } },
    { label: "היסטוריה", filters: { when: { key: "when", op: "in", values: ["PAST"] } } },
    { label: "מבוטלות", filters: { status: { key: "status", op: "in", values: ["CANCELLED"] } } },
  ];
}

/**
 * ניהול הזמנות: המסך המרכזי, ואותו רכיב בדיוק בכרטיס הלקוח (customer). הנתונים והפעולות מגיעים מאותם נתיבי שרת,
 * ולכן שינוי במקום אחד משתקף בשני. פעולות כספיות מוצגות רק כשהניהול הכספי פעיל (financeEnabled).
 */
export function BookingsManager({
  customer,
  financeEnabled,
  shiftsEnabled,
  version = 0,
  onChanged,
}: {
  customer?: CustomerRef;
  financeEnabled: boolean;
  shiftsEnabled: boolean;
  /** עולה כשאזור אחר בעמוד שינה נתונים */
  version?: number;
  onChanged?: () => void;
}) {
  const PAGE_SIZE = customer ? 20 : 50;
  const filterState = useTableFilters();
  const { applied, sort, appliedKey, page, setPage } = filterState;
  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [busyId, setBusyId] = useState<string | null>(null);

  const [policy, setPolicy] = useState<{ appt: Appointment; action: string } | null>(null);
  const [debt, setDebt] = useState<DebtView | null>(null);
  const [exception, setException] = useState<ExceptionRow | null>(null);
  const [refund, setRefund] = useState<{ paymentId: string; maxAgorot: number } | null>(null);
  const [checkout, setCheckout] = useState<{ id: string; customerName: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [resumeHold, setResumeHold] = useState<string | undefined>();
  const paymentsGate = usePaymentsGate();

  // חזרה מדף התשלום של Grow (ראו booking/checkout/[id]): /admin/appointments?hold=<id> פותח שוב את מסך התשלום של אותה הזמנה
  useEffect(() => {
    if (customer) return;
    const id = new URLSearchParams(window.location.search).get("hold");
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) return;
    window.history.replaceState(null, "", window.location.pathname);
    setResumeHold(id);
    setCreating(true);
  }, [customer]);

  // הסינון, המיון והדפדוף מתבצעים בשרת על כל ההזמנות
  function loadAppointments() {
    const params = buildListParams({ search: applied.search, filters: applied.filters, sort, page, pageSize: PAGE_SIZE });
    if (customer) params.set("userId", customer.id);
    fetch(`/api/admin/appointments?${params}`)
      .then((res) => res.json())
      .then((data) => {
        setNow(Date.now());
        setAppointments(Array.isArray(data?.appointments) ? data.appointments : []);
        const nextTotal = typeof data?.total === "number" ? data.total : 0;
        setTotal(nextTotal);
        // אחרי ביטול/סינון העמוד עלול לא להתקיים: חוזרים לעמוד התקין האחרון
        if (clampPage(page, nextTotal, PAGE_SIZE) !== page) setPage(clampPage(page, nextTotal, PAGE_SIZE));
      });
  }

  useEffect(loadAppointments, [appliedKey, page, version]); // eslint-disable-line react-hooks/exhaustive-deps

  /** אחרי כל שינוי: רענון הרשימה, ובכרטיס הלקוח גם שאר האזורים */
  function changed() {
    if (onChanged) onChanged();
    else loadAppointments();
  }

  const tell: Tell = (tone, text) => setNotice({ tone, text });
  const done = (text: string) => {
    tell("success", text);
    changed();
  };

  async function handleCancel(a: Appointment) {
    const late = new Date(a.startTime).getTime() - now < 24 * 3600_000;
    const retro = isRetroactive(a);
    // הזמנה רטרואקטיבית מבוטלת תמיד במסלול עם ההחזר, שמוחל גם את החוב שנרשם עליה
    const paid = retro || a.hasSucceededPayment || a.paidFromBalanceMinutes > 0 || a.status === "PENDING_PAYMENT";
    const consequence = a.status === "PENDING_PAYMENT" ? "ההחזקה תשוחרר." : retro ? "זו הזמנה רטרואקטיבית, ולכן הביטול נחשב תיקון רישום: תשלום יוחזר (מזומן או העברה נרשמים כהחזר ממתין), שעות יוחזרו וחוב פתוח יימחל." : paid ? "ההחזר, אם מגיע, נעשה לפי מדיניות הביטולים." : late ? "זהו ביטול פחות מ-24 שעות לפני ההתחלה: לפי מדיניות הביטולים ייווצר חוב." : "";
    if (!window.confirm(`לבטל את ההזמנה של ${a.user.name}? ${consequence}`.trim())) return;
    setBusyId(a.id);
    // הזמנה ששולמה (בכסף או מהיתרה) או החזקה מבוטלת רק במסלול הביטול עם החזר
    const res = paid ? await api(`/api/payments/bookings/${a.id}/cancel`, { body: {} }) : await api(`/api/appointments/${a.id}`, { method: "DELETE" });
    setBusyId(null);
    if (res.ok) done("ההזמנה בוטלה");
    else tell("error", res.data.error ?? "הביטול נכשל");
  }

  // דרישה: בלי מנגנון תשלום פעיל אסור לאשר הזמנה בלי תשלום — חוסמים עם הסבר ברור, בלי ליפול חזרה לאישור חינמי
  const paymentsBlocked = paymentsGate.loaded && !paymentsGate.enabled;

  function rowActions(a: Appointment) {
    const out: React.ReactNode[] = [];
    const button = (key: string, label: string, onClick: () => void, className = "btn-secondary") => (
      <button key={key} type="button" className={`btn btn-sm ${className}`} disabled={busyId === a.id} onClick={onClick}>{label}</button>
    );
    const holdActive = a.status === "PENDING_PAYMENT" && !!a.holdExpiresAt && new Date(a.holdExpiresAt).getTime() > now;
    if (holdActive && a.source === "ADMIN") out.push(button("pay", "המשך לתשלום", () => setCheckout({ id: a.id, customerName: a.user.name }), "btn-primary"));
    if (!a.isSession && (holdActive || (a.status === "CONFIRMED" && (new Date(a.endTime).getTime() > now || isRetroactive(a)))))
      out.push(button("cancel", busyId === a.id ? "מבטל..." : holdActive ? "שחרור החזקה" : "ביטול", () => void handleCancel(a), "btn-danger"));
    if (financeEnabled) {
      for (const action of availableBookingActions(a)) {
        if (action === "late-debt" && a.debts.length > 0) continue;
        out.push(button(action, BOOKING_ACTION_LABEL[action], () => setPolicy({ appt: a, action })));
      }
      for (const d of a.debts) out.push(button(d.id, d.status === "OPEN" || d.status === "IN_REVIEW" ? "טיפול בחוב" : "פרטי חוב", () => setDebt(d)));
      if (a.refundException) out.push(button("exception", "חריג החזר", () => setException(a.refundException)));
      if (a.refundable) out.push(button("refund", "החזר", () => setRefund(a.refundable)));
    }
    if (a.isSession && a.shiftId && shiftsEnabled)
      out.push(<Link key="session" className="btn btn-secondary btn-sm" href={`/admin/shifts?open=${a.shiftId}`}>לניהול המשמרת</Link>);
    return out;
  }

  const notApproved = !!customer && customer.status !== "APPROVED";

  return (
    <div className="space-y-4" data-testid="bookings-manager">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {notApproved && <p className="text-sm text-stone-500 me-auto">הזמנה ידנית אפשרית רק ללקוח מאושר.</p>}
        <button type="button" disabled={notApproved || paymentsBlocked} onClick={() => setCreating(true)} className="btn btn-sm btn-primary" data-testid="new-order">
          <Icon name="plus" className="w-4 h-4" />
          הזמנה חדשה
        </button>
      </div>

      {paymentsBlocked && <p className="text-sm text-stone-500">{renderMessage("MANUAL_BOOKING_PAYMENTS_OFF")}</p>}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      <QuickViews views={quickViews()} filters={filterState.filters} onSelect={filterState.setFilters} />
      <TableFilterBar state={filterState} fields={customer ? FILTER_FIELDS.filter((f) => !f.key.startsWith("user")) : FILTER_FIELDS} searchPlaceholder={customer ? "חיפוש לפי חדר או הערות..." : "חיפוש לפי לקוח, טלפון, חדר או הערות..."} searchLabel="חיפוש הזמנות" total={total} />

      <div>
        {appointments === null ? (
          <Loading />
        ) : appointments.length === 0 ? (
          <EmptyState>{filterState.active.length > 0 || applied.search ? "לא נמצאו הזמנות התואמות לחיפוש ולמסננים." : "אין הזמנות עדיין."}</EmptyState>
        ) : (
          <div className="card overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <SortableTh label="מועד" sortKey="startTime" state={filterState} />
                  <SortableTh label="חדר" sortKey="room" state={filterState} />
                  {!customer && <SortableTh label="לקוח" sortKey="userName" state={filterState} />}
                  <SortableTh label="סטטוס" sortKey="status" state={filterState} />
                  <th scope="col">תשלום</th>
                  <th scope="col">פעולות</th>
                </tr>
              </thead>
              <tbody>
                {appointments.map((a) => {
                  const pay = bookingPaymentState(a, now);
                  const time = (iso: string) => new Date(iso).toLocaleTimeString("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" });
                  return (
                    <tr key={a.id} className={a.status === "CANCELLED" ? "bg-cream-50" : ""}>
                      <td className="whitespace-nowrap tabular-nums">
                        <span className="block text-stone-600">{new Date(a.startTime).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric" })}</span>
                        <span className="font-semibold text-stone-800" dir="ltr">{time(a.startTime)} – {time(a.endTime)}</span>
                        {isRetroactive(a) && <span className="block text-xs text-amber-800">רטרואקטיבית · נקלטה {new Date(a.createdAt).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric" })}</span>}
                      </td>
                      <td className="whitespace-nowrap">
                        <span className="flex items-center gap-2">
                          <span className={`w-2 h-2 rounded-full ${ROOM_ACCENTS[a.room.key].dot}`} />
                          {ROOM_LABELS[a.room.key]}
                        </span>
                        {a.notes && <span className="block text-xs text-stone-500 whitespace-normal max-w-48">{a.notes}</span>}
                      </td>
                      {!customer && (
                        <td>
                          <Link className="font-semibold text-brand-700 underline" href={`/admin/users/${a.user.id}`}>{a.user.name}</Link>
                          <div className="text-xs text-stone-500">{a.user.phone ?? a.user.email ?? "—"}</div>
                        </td>
                      )}
                      <td>
                        <ToneBadge tone={a.status === "CONFIRMED" ? "ok" : a.status === "CANCELLED" ? "bad" : "pending"}>
                          {a.status === "CONFIRMED" ? "מאושר" : a.status === "CANCELLED" ? (a.cancelledByCapsule ? "בוטל ע״י הקפסולה" : "מבוטל") : "ממתינה לתשלום"}
                        </ToneBadge>
                        <span className="block text-xs text-stone-500 mt-1">מקור: {SOURCE_LABEL[a.source]}</span>
                        {a.noShowAt && <span className="block text-xs text-stone-500">אי הגעה</span>}
                        {!!a.overrunMinutes && <span className="block text-xs text-stone-500">חריגה {a.overrunMinutes} דק׳</span>}
                      </td>
                      <td>
                        <ToneBadge tone={pay.tone}>{pay.label}</ToneBadge>
                        {a.paidCashAgorot > 0 && <span className="block text-xs mt-1 tabular-nums">{shekel(a.paidCashAgorot)}</span>}
                        {a.debts.filter((d) => d.remainingAgorot > 0).map((d) => <span key={d.id} className="block text-xs mt-1 tabular-nums">יתרה: {shekel(d.remainingAgorot)}</span>)}
                      </td>
                      <td><span className="flex flex-wrap gap-1 min-w-32">{rowActions(a)}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {total !== null && <Pager page={page} pageSize={PAGE_SIZE} total={total} onPage={setPage} />}
      </div>

      {policy && <BookingPolicyDialog appt={policy.appt} action={policy.action} onClose={() => setPolicy(null)} onDone={(t) => { setPolicy(null); done(t); }} onError={(t) => tell("error", t)} />}
      {debt && <DebtDialog debt={debt} onClose={() => setDebt(null)} onDone={(t) => { setDebt(null); done(t); }} onError={(t) => tell("error", t)} />}
      {exception && <ExceptionDialog row={exception} onClose={() => setException(null)} onDone={(t) => { setException(null); done(t); }} onError={(t) => tell("error", t)} />}
      {refund && <RefundDialog paymentId={refund.paymentId} maxAgorot={refund.maxAgorot} onClose={() => setRefund(null)} onDone={(t) => { setRefund(null); done(t); }} onError={(t) => tell("error", t)} />}
      {creating && (
        <ManualOrderDialog
          kind="BOOKING"
          customer={customer}
          resumeHold={resumeHold}
          onClose={() => { setCreating(false); setResumeHold(undefined); changed(); }}
          onDone={(t) => { setCreating(false); setResumeHold(undefined); done(t); }}
          onChanged={changed}
        />
      )}
      {checkout && (
        <Dialog title="תשלום להזמנה" labelId="row-checkout" onClose={() => { setCheckout(null); changed(); }}>
          <AdminCheckout appointmentId={checkout.id} customerName={checkout.customerName} onConfirmed={() => { setCheckout(null); done("ההזמנה אושרה"); }} onCancelled={() => { setCheckout(null); changed(); }} />
          <div className="flex justify-end">
            <button type="button" className="btn btn-secondary" onClick={() => { setCheckout(null); changed(); }}>סגירה</button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
