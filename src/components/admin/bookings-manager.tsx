"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { buildTimeOptions, combineDateAndTime, todayIsoDate, DURATION_OPTIONS } from "@/lib/slots";
import { fitsOpening, isClosedDate, parseTimeOption } from "@/lib/opening-hours";
import { useDayHours } from "@/lib/use-day-hours";
import { DayHours } from "@/components/hours-summary";
import type { RoomKey } from "@/generated/prisma/client";
import { Alert, EmptyState, Icon, Loading, ROOM_ACCENTS, SectionTitle } from "@/components/ui";
import { Pager, SortableTh, TableFilterBar, useTableFilters } from "@/components/table-filter";
import { buildListParams, clampPage, type Filter, type FilterField } from "@/lib/table-filters";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { api, shekel, usePaymentsGate } from "@/lib/payments/client";
import { AdminCheckout } from "@/components/payments/admin-checkout";
import { renderMessage } from "@/lib/booking-messages";
import { ToneBadge, Dialog } from "@/components/shifts/bits";
import { DebtBookingDialog, DebtDialog, ExceptionDialog, RefundDialog, type DebtView, type ExceptionRow } from "@/components/finance/finance-actions";
import { BOOKING_ACTION_LABEL, BookingPolicyDialog, availableBookingActions, type PolicyAppointment } from "@/components/finance/policy-actions";
import { QuickViews, type CustomerRef, type Tell } from "@/components/admin/shared";
import { bookingPaymentState } from "@/lib/admin/payment-state";

type Appointment = Omit<PolicyAppointment, "room"> & {
  id: string;
  notes: string | null;
  source: "WEB" | "IVR" | "ADMIN" | "SHIFT";
  room: { key: RoomKey; name: string };
  user: { id: string; name: string; email: string | null; phone: string | null };
  holdExpiresAt: string | null;
  paidCashAgorot: number;
  shiftId: string | null;
  hasSucceededPayment: boolean;
  refunds: { status: string }[];
  refundable: { paymentId: string; maxAgorot: number } | null;
  debts: DebtView[];
  refundException: ExceptionRow | null;
};

type UserOption = { id: string; name: string; email: string | null; phone: string | null };

const TIME_OPTIONS = buildTimeOptions();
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
  const [debtBooking, setDebtBooking] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userOptions, setUserOptions] = useState<UserOption[]>([]);
  const [selectedUserId, setSelectedUserId] = useState(customer?.id ?? "");
  const [selectedUserName, setSelectedUserName] = useState(customer?.name ?? "");
  const [newRoomKey, setNewRoomKey] = useState<RoomKey>("ROOM1");
  const [newDate, setNewDate] = useState(todayIsoDate());
  const [newTime, setNewTime] = useState("08:00");
  const [timeTouched, setTimeTouched] = useState(false);
  const [newDuration, setNewDuration] = useState(30);
  const [newNotes, setNewNotes] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [formSubmitting, setFormSubmitting] = useState(false);
  // שם הלקוח שההזמנה שלו אושרה (מוצג בהודעת ההצלחה); null = אין הודעה
  const [createSuccess, setCreateSuccess] = useState<string | null>(null);
  // החזקה (10 דק') שנוצרה וממתינה להשלמת תשלום/יתרה; כל עוד היא קיימת, הטופס מציג את מסך התשלום במקום השדות
  const [activeHold, setActiveHold] = useState<{
    id: string;
    customerName: string;
  } | null>(null);
  const paymentsGate = usePaymentsGate();

  // חזרה מדף התשלום של Grow (ראו booking/checkout/[id]): /admin/appointments?hold=<id> פותח שוב את מסך התשלום של אותה הזמנה
  useEffect(() => {
    if (customer) return;
    const id = new URLSearchParams(window.location.search).get("hold");
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) return;
    window.history.replaceState(null, "", window.location.pathname);
    setShowForm(true);
    setActiveHold({ id, customerName: "הלקוח" });
  }, [customer]);

  // שעות הפעילות של התאריך הנבחר (מקור מרכזי). שבת סגורה לכולם; מחוץ לשעות בימי חול המנהל רשאי לקבוע (חריג)
  const { day: newDayHours } = useDayHours(newDate);
  const saturdayClosed = isClosedDate(newDate);
  // יום סגור (שבת, או יום שהוגדר כסגור בשעות הפעילות) חוסם גם מנהל; שעות מחוץ לפעילות בימי פעילות — מותר למנהל
  const dayClosed = saturdayClosed || !!newDayHours?.closed;
  const insideHours = (t: string) =>
    !!newDayHours &&
    fitsOpening(
      newDayHours,
      parseTimeOption(t),
      parseTimeOption(t) + newDuration,
    );
  const openOptions = TIME_OPTIONS.filter(insideHours);
  const outsideOptions = TIME_OPTIONS.filter((t) => !insideHours(t));
  // כל עוד המנהל לא בחר שעה בעצמו — ברירת המחדל היא תחילת החלון הפתוח הראשון (כשיש)
  const time = timeTouched ? newTime : (openOptions[0] ?? newTime);
  const selectedOutside = !!newDayHours && !dayClosed && !insideHours(time);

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

  useEffect(() => {
    const handle = setTimeout(() => {
      if (userSearch.trim().length < 2) {
        setUserOptions([]);
        return;
      }
      fetch(`/api/admin/users?search=${encodeURIComponent(userSearch)}`)
        .then((res) => res.json())
        .then((data) => setUserOptions(Array.isArray(data) ? data : []));
    }, 300);
    return () => clearTimeout(handle);
  }, [userSearch]);

  // נעלמת לבד אחרי כמה שניות, גם אם הטופס נסגר/התאפס בינתיים
  useEffect(() => {
    if (!createSuccess) return;
    const handle = setTimeout(() => setCreateSuccess(null), 8000);
    return () => clearTimeout(handle);
  }, [createSuccess]);

  async function handleCancel(a: Appointment) {
    const late = new Date(a.startTime).getTime() - now < 24 * 3600_000;
    const paid = a.hasSucceededPayment || a.paidFromBalanceMinutes > 0 || a.status === "PENDING_PAYMENT";
    const consequence = a.status === "PENDING_PAYMENT" ? "ההחזקה תשוחרר." : paid ? "ההחזר, אם מגיע, נעשה לפי מדיניות הביטולים." : late ? "זהו ביטול פחות מ-24 שעות לפני ההתחלה: לפי מדיניות הביטולים ייווצר חוב." : "";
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

  function closeForm() {
    setShowForm(false);
    setActiveHold(null);
    setFormError(null);
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    setCreateSuccess(null);
    if (!selectedUserId) {
      setFormError(renderMessage("SELECT_CUSTOMER"));
      return;
    }
    if (paymentsBlocked) {
      setFormError(renderMessage("MANUAL_BOOKING_PAYMENTS_OFF"));
      return;
    }
    setFormSubmitting(true);

    const start = combineDateAndTime(newDate, time);
    const end = new Date(start.getTime() + newDuration * 60000);

    try {
      // יוצרים החזקה בלבד (10 דק'); ההזמנה מאושרת רק אחרי תשלום/יתרה אמיתיים דרך AdminCheckout למטה
      const res = await fetch("/api/admin/payments/holds", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          userId: selectedUserId,
          roomKey: newRoomKey,
          startTime: start.toISOString(),
          endTime: end.toISOString(),
          notes: newNotes,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setFormError(
          res.status === 404
            ? renderMessage("MANUAL_BOOKING_PAYMENTS_OFF")
            : (data.error ?? renderMessage("GENERIC_ERROR")),
        );
        return;
      }
      setActiveHold({
        id: data.appointmentId,
        customerName: selectedUserName || "הלקוח",
      });
    } finally {
      setFormSubmitting(false);
    }
  }

  function rowActions(a: Appointment) {
    const out: React.ReactNode[] = [];
    const button = (key: string, label: string, onClick: () => void, className = "btn-secondary") => (
      <button key={key} type="button" className={`btn btn-sm ${className}`} disabled={busyId === a.id} onClick={onClick}>{label}</button>
    );
    const holdActive = a.status === "PENDING_PAYMENT" && !!a.holdExpiresAt && new Date(a.holdExpiresAt).getTime() > now;
    if (holdActive && a.source === "ADMIN") out.push(button("pay", "המשך לתשלום", () => setCheckout({ id: a.id, customerName: a.user.name }), "btn-primary"));
    if (!a.isSession && (holdActive || (a.status === "CONFIRMED" && new Date(a.endTime).getTime() > now)))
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
      out.push(<Link key="session" className="btn btn-secondary btn-sm" href={`/admin/shifts?open=${a.shiftId}`}>לניהול הססיה</Link>);
    return out;
  }

  const notApproved = !!customer && customer.status !== "APPROVED";

  return (
    <div className="space-y-4" data-testid="bookings-manager">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {notApproved && <p className="text-sm text-stone-500 me-auto">הזמנה ידנית אפשרית רק ללקוח מאושר.</p>}
        {financeEnabled && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={notApproved} onClick={() => setDebtBooking(true)}>
            הזמנה בתשלום דחוי (חוב)
          </button>
        )}
        <button type="button" disabled={notApproved} onClick={() => (showForm ? closeForm() : setShowForm(true))} className={`btn btn-sm ${showForm ? "btn-secondary" : "btn-primary"}`}>
          <Icon name={showForm ? "x" : "plus"} className="w-4 h-4" />
          {showForm ? "ביטול" : "הזמנה ידנית"}
        </button>
      </div>

      {createSuccess && <Alert tone="success">ההזמנה אושרה ושולמה: הקליניקה נשמרה עבור {createSuccess}.</Alert>}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}

      {showForm && (
        <div className="card p-5 sm:p-6 space-y-5">
          <SectionTitle>הזמנה ידנית{customer ? ` עבור ${customer.name}` : ""}</SectionTitle>
          {activeHold ? (
            <AdminCheckout
              appointmentId={activeHold.id}
              customerName={activeHold.customerName}
              onConfirmed={(name) => {
                setActiveHold(null);
                setShowForm(false);
                setSelectedUserId(customer?.id ?? "");
                setSelectedUserName(customer?.name ?? "");
                setUserSearch("");
                setNewNotes("");
                setCreateSuccess(name);
                changed();
              }}
              onCancelled={() => {
                setActiveHold(null);
                changed();
              }}
            />
          ) : (
            <form onSubmit={handleCreate} className="space-y-5">
              {!customer && (
              <div>
                <label htmlFor="new-user" className="field-label">
                  חיפוש לקוח (שם, אימייל או טלפון)
                </label>
                <input
                  id="new-user"
                  value={userSearch}
                  onChange={(e) => {
                    setUserSearch(e.target.value);
                    setSelectedUserId("");
                    setSelectedUserName("");
                  }}
                  placeholder="לדוגמה: israel@example.com או 0501234567"
                  className="field"
                />
                {userOptions.length > 0 && !selectedUserId && (
                  <ul className="mt-1.5 card shadow-lift divide-y divide-cream-100 max-h-48 overflow-auto">
                    {userOptions.map((u) => (
                      <li
                        key={u.id}
                        onClick={() => {
                          setSelectedUserId(u.id);
                          setSelectedUserName(u.name);
                          setUserSearch(
                            `${u.name} (${u.email ?? u.phone ?? "טלפון"})`,
                          );
                          setUserOptions([]);
                          setFormError(null);
                        }}
                        className="px-4 py-2.5 text-sm hover:bg-brand-50 cursor-pointer"
                      >
                        <span className="font-semibold text-stone-800">
                          {u.name}
                        </span>
                        <span className="text-stone-500">
                          {" "}
                          · {u.email ?? u.phone ?? "—"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {selectedUserId && (
                  <p className="text-xs text-brand-700 font-semibold mt-1.5 flex items-center gap-1">
                    <Icon name="check" className="w-3.5 h-3.5" />
                    לקוח נבחר
                  </p>
                )}
              </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <label htmlFor="new-room" className="field-label">
                    חדר
                  </label>
                  <select
                    id="new-room"
                    value={newRoomKey}
                    onChange={(e) => setNewRoomKey(e.target.value as RoomKey)}
                    className="field"
                  >
                    {ROOM_KEYS.map((key) => (
                      <option key={key} value={key}>
                        {ROOM_LABELS[key]}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="new-duration" className="field-label">
                    משך
                  </label>
                  <select
                    id="new-duration"
                    value={newDuration}
                    onChange={(e) => setNewDuration(Number(e.target.value))}
                    className="field"
                  >
                    {DURATION_OPTIONS.map((opt) => (
                      <option key={opt.minutes} value={opt.minutes}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="new-date" className="field-label">
                    תאריך
                  </label>
                  <input
                    id="new-date"
                    type="date"
                    value={newDate}
                    onChange={(e) => {
                      setNewDate(e.target.value);
                      setTimeTouched(false);
                    }}
                    className="field"
                  />
                </div>
                <div>
                  <label htmlFor="new-time" className="field-label">
                    שעה
                  </label>
                  <select
                    id="new-time"
                    value={time}
                    onChange={(e) => {
                      setNewTime(e.target.value);
                      setTimeTouched(true);
                    }}
                    disabled={dayClosed}
                    className="field"
                  >
                    {dayClosed ? (
                      <option value={time}>{time}</option>
                    ) : (
                      <>
                        {openOptions.length > 0 && (
                          <optgroup label="בשעות הפעילות">
                            {openOptions.map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="מחוץ לשעות הפעילות (חריג מנהל)">
                          {outsideOptions.map((t) => (
                            <option key={t} value={t}>
                              {t} · מחוץ לפעילות
                            </option>
                          ))}
                        </optgroup>
                      </>
                    )}
                  </select>
                </div>
              </div>

              <div
                className="rounded-xl bg-cream-50 ring-1 ring-cream-200 px-4 py-3 space-y-2"
                aria-live="polite"
              >
                <p className="text-sm font-semibold text-stone-600">
                  שעות הפעילות בתאריך הנבחר:
                </p>
                {dayClosed ? (
                  <p className="text-sm font-semibold text-red-700">
                    {saturdayClosed ? "יום שבת סגור" : "היום הוגדר כסגור"} — לא
                    ניתן להמין בו קליניקה, גם למנהל.
                  </p>
                ) : newDayHours ? (
                  <>
                    <DayHours day={newDayHours} />
                    {selectedOutside && (
                      <p className="text-sm font-semibold text-amber-800">
                        השעה שנבחרה מחוץ לשעות הפעילות. כמנהל אפשר לקבוע בה
                        הזמנה (חריג).
                      </p>
                    )}
                  </>
                ) : (
                  <p className="text-sm text-stone-500">טוען...</p>
                )}
              </div>

              <div>
                <label htmlFor="new-notes" className="field-label">
                  הערות
                </label>
                <input
                  id="new-notes"
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  className="field"
                />
              </div>

              {paymentsBlocked && (
                <Alert variant="soft" tone="error">
                  {renderMessage("MANUAL_BOOKING_PAYMENTS_OFF")}
                </Alert>
              )}
              {formError && (
                <Alert variant="soft" tone="error">
                  {formError}
                </Alert>
              )}

              <button
                type="submit"
                disabled={formSubmitting || dayClosed || paymentsBlocked}
                className="btn btn-primary"
              >
                {formSubmitting ? "יוצר החזקה..." : "הזמנת קליניקה"}
              </button>
            </form>
          )}
        </div>
      )}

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
                        <span className="font-semibold text-stone-800">{time(a.startTime)} – {time(a.endTime)}</span>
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
      {debtBooking && <DebtBookingDialog presetUser={customer} onClose={() => setDebtBooking(false)} onDone={(t) => { setDebtBooking(false); done(t); }} />}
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
