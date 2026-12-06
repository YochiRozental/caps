"use client";

import { useEffect, useState } from "react";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import {
  buildTimeOptions,
  combineDateAndTime,
  todayIsoDate,
  DURATION_OPTIONS,
} from "@/lib/slots";
import {
  fitsOpening,
  isClosedDate,
  parseTimeOption,
} from "@/lib/opening-hours";
import { useDayHours } from "@/lib/use-day-hours";
import { DayHours } from "@/components/hours-summary";
import type { RoomKey } from "@/generated/prisma/client";
import {
  Alert,
  EmptyState,
  Icon,
  Loading,
  PageHeader,
  ROOM_ACCENTS,
  SectionTitle,
} from "@/components/ui";
import {
  Pager,
  SortableTh,
  TableFilterBar,
  useTableFilters,
} from "@/components/table-filter";
import {
  buildListParams,
  clampPage,
  type Filter,
  type FilterField,
} from "@/lib/table-filters";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { usePaymentsGate } from "@/lib/payments/client";
import { AdminCheckout } from "@/components/payments/admin-checkout";

type Appointment = {
  id: string;
  startTime: string;
  endTime: string;
  status: "CONFIRMED" | "CANCELLED";
  notes: string | null;
  source: "WEB" | "IVR" | "ADMIN" | "SHIFT";
  room: { key: RoomKey; name: string };
  user: {
    id: string;
    name: string;
    email: string | null;
    phone: string | null;
  };
};

type UserOption = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
};

const TIME_OPTIONS = buildTimeOptions();
const PAGE_SIZE = 50;

const FILTER_FIELDS: FilterField[] = [
  { key: "startTime", label: "תאריך ההזמנה", type: "date" },
  {
    key: "room",
    label: "חדר",
    type: "select",
    options: ROOM_KEYS.map((key) => ({ value: key, label: ROOM_LABELS[key] })),
  },
  {
    key: "status",
    label: "סטטוס",
    type: "select",
    options: [
      { value: "CONFIRMED", label: "מאושר" },
      { value: "CANCELLED", label: "מבוטל" },
    ],
  },
  {
    key: "source",
    label: "מקור",
    type: "select",
    options: [
      { value: "WEB", label: "אתר" },
      { value: "ADMIN", label: "ניהול" },
      { value: "IVR", label: "IVR" },
      { value: "SHIFT", label: "משמרת" },
    ],
  },
  { key: "userName", label: "שם לקוח", type: "text" },
  { key: "userEmail", label: "אימייל לקוח", type: "text", nullable: true },
  { key: "userPhone", label: "טלפון לקוח", type: "text", nullable: true },
  { key: "notes", label: "הערות", type: "text", nullable: true },
  { key: "createdAt", label: "תאריך יצירה", type: "date" },
];

/** ברירת המחדל כמו קודם: הזמנות היום. אפשר להסיר את התגית כדי לראות את כל ההזמנות */
function defaultFilters(): Record<string, Filter> {
  const today = jerusalemTodayIso();
  return {
    startTime: { key: "startTime", op: "between", value: today, value2: today },
  };
}

export default function AdminAppointmentsPage() {
  const filterState = useTableFilters(defaultFilters());
  const { applied, sort, appliedKey, page, setPage } = filterState;
  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const [showForm, setShowForm] = useState(false);
  const [userSearch, setUserSearch] = useState("");
  const [userOptions, setUserOptions] = useState<UserOption[]>([]);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [selectedUserName, setSelectedUserName] = useState("");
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
    const id = new URLSearchParams(window.location.search).get("hold");
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) return;
    window.history.replaceState(null, "", window.location.pathname);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- שחזור המסך מפרמטר הכתובת פעם אחת בטעינה
    setShowForm(true);
    setActiveHold({ id, customerName: "הלקוח" });
  }, []);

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

  // הסינון מתבצע בשרת על כל ההזמנות, לא רק על העמוד הנוכחי
  function loadAppointments() {
    const params = buildListParams({
      search: applied.search,
      filters: applied.filters,
      sort,
      page,
      pageSize: PAGE_SIZE,
    });
    fetch(`/api/admin/appointments?${params}`)
      .then((res) => res.json())
      .then((data) => {
        setAppointments(
          Array.isArray(data?.appointments) ? data.appointments : [],
        );
        const nextTotal = typeof data?.total === "number" ? data.total : 0;
        setTotal(nextTotal);
        // אחרי מחיקה/ביטול/סינון העמוד עלול לא להתקיים — חוזרים לעמוד התקין האחרון
        if (clampPage(page, nextTotal, PAGE_SIZE) !== page)
          setPage(clampPage(page, nextTotal, PAGE_SIZE));
      });
  }

  useEffect(loadAppointments, [appliedKey, page]); // eslint-disable-line react-hooks/exhaustive-deps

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

  async function handleCancel(id: string) {
    setCancellingId(id);
    await fetch(`/api/appointments/${id}`, { method: "DELETE" });
    setCancellingId(null);
    loadAppointments();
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
      setFormError("יש לבחור לקוח קיים (חיפוש לפי אימייל או שם)");
      return;
    }
    if (paymentsBlocked) {
      setFormError(
        "הזמנת קליניקה ידנית דורשת הפעלת מנגנון תשלום. לא ניתן לאשר הזמנה בלי תשלום או ניצול יתרה.",
      );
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
            ? "הזמנת קליניקה ידנית דורשת הפעלת מנגנון תשלום. לא ניתן לאשר הזמנה בלי תשלום או ניצול יתרה."
            : (data.error ?? "שגיאה ביצירת ההחזקה"),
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

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="תפעול"
        title="ניהול הזמנות"
        subtitle="צפייה, סינון, ביטול וקביעה ידנית של הזמנות"
        actions={
          <button
            onClick={() => (showForm ? closeForm() : setShowForm(true))}
            className={`btn ${showForm ? "btn-secondary" : "btn-primary"}`}
          >
            <Icon name={showForm ? "x" : "plus"} className="w-4 h-4" />
            {showForm ? "ביטול" : "הזמנת קליניקה ידנית"}
          </button>
        }
      />

      {createSuccess && (
        <Alert tone="success">ההזמנה אושרה ושולמה: הקליניקה נשמרה עבור {createSuccess}.</Alert>
      )}

      <TableFilterBar
        state={filterState}
        fields={FILTER_FIELDS}
        searchPlaceholder="חיפוש לפי לקוח, טלפון, חדר או הערות..."
        searchLabel="חיפוש הזמנות"
        total={total}
      />

      {showForm && (
        <div className="card p-5 sm:p-6 space-y-5">
          <SectionTitle>הזמנת קליניקה ידנית</SectionTitle>
          {activeHold ? (
            <AdminCheckout
              appointmentId={activeHold.id}
              customerName={activeHold.customerName}
              onConfirmed={(name) => {
                setActiveHold(null);
                setShowForm(false);
                setSelectedUserId("");
                setSelectedUserName("");
                setUserSearch("");
                setNewNotes("");
                setCreateSuccess(name);
                loadAppointments();
              }}
              onCancelled={() => setActiveHold(null)}
            />
          ) : (
            <form onSubmit={handleCreate} className="space-y-5">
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
                <Alert tone="error">
                  הזמנת קליניקה ידנית דורשת הפעלת מנגנון תשלום (כסף או ניצול
                  יתרה). כרגע מנגנון התשלום אינו פעיל בסביבה זו, ולכן לא ניתן
                  לאשר הזמנה חדשה במסך זה.
                </Alert>
              )}
              {formError && <Alert tone="error">{formError}</Alert>}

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

      <div>
        {appointments === null ? (
          <Loading />
        ) : appointments.length === 0 ? (
          <EmptyState>
            {filterState.active.length > 0 || applied.search
              ? "לא נמצאו הזמנות התואמות לחיפוש ולמסננים."
              : "אין הזמנות עדיין."}
          </EmptyState>
        ) : (
          <div className="card overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <SortableTh
                    label="תאריך"
                    sortKey="startTime"
                    state={filterState}
                  />
                  <th scope="col">שעה</th>
                  <SortableTh label="חדר" sortKey="room" state={filterState} />
                  <SortableTh
                    label="לקוח"
                    sortKey="userName"
                    state={filterState}
                  />
                  <SortableTh
                    label="טלפון"
                    sortKey="userPhone"
                    state={filterState}
                  />
                  <SortableTh
                    label="מקור"
                    sortKey="source"
                    state={filterState}
                  />
                  <SortableTh
                    label="סטטוס"
                    sortKey="status"
                    state={filterState}
                  />
                  <th scope="col"><span className="sr-only">פעולות</span></th>
                </tr>
              </thead>
              <tbody>
                {appointments.map((a) => (
                  <tr
                    key={a.id}
                    className={a.status === "CANCELLED" ? "opacity-55" : ""}
                  >
                    <td className="whitespace-nowrap tabular-nums text-stone-600">
                      {new Date(a.startTime).toLocaleDateString("he-IL", {
                        day: "2-digit",
                        month: "2-digit",
                        year: "numeric",
                      })}
                    </td>
                    <td className="whitespace-nowrap font-semibold text-stone-800 tabular-nums">
                      {new Date(a.startTime).toLocaleTimeString("he-IL", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                      {" – "}
                      {new Date(a.endTime).toLocaleTimeString("he-IL", {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </td>
                    <td className="whitespace-nowrap">
                      <span className="flex items-center gap-2">
                        <span
                          className={`w-2 h-2 rounded-full ${ROOM_ACCENTS[a.room.key].dot}`}
                        />
                        {ROOM_LABELS[a.room.key]}
                      </span>
                    </td>
                    <td>
                      <span className="font-semibold text-stone-800">
                        {a.user.name}
                      </span>
                      <div className="text-xs text-stone-400">
                        {a.user.email ?? "—"}
                      </div>
                    </td>
                    <td className="tabular-nums whitespace-nowrap text-stone-600">
                      {a.user.phone ?? "—"}
                    </td>
                    <td>
                      <span className="badge bg-cream-100 text-stone-600">
                        {a.source === "WEB"
                          ? "אתר"
                          : a.source === "ADMIN"
                            ? "ניהול"
                            : a.source === "SHIFT"
                              ? "משמרת"
                              : "IVR"}
                      </span>
                    </td>
                    <td>
                      {a.status === "CONFIRMED" ? (
                        <span className="badge bg-brand-50 text-brand-700">
                          מאושר
                        </span>
                      ) : (
                        <span className="badge bg-red-50 text-red-600">
                          מבוטל
                        </span>
                      )}
                    </td>
                    <td>
                      {a.status === "CONFIRMED" && (
                        <button
                          onClick={() => handleCancel(a.id)}
                          disabled={cancellingId === a.id}
                          className="btn btn-danger btn-sm"
                        >
                          {cancellingId === a.id ? "מבטל..." : "ביטול"}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {total !== null && (
          <Pager
            page={page}
            pageSize={PAGE_SIZE}
            total={total}
            onPage={setPage}
          />
        )}
      </div>
    </div>
  );
}
