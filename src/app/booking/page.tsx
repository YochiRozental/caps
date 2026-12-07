"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import {
  activityMatches,
  explainUnavailable,
  formatMinutes,
  formatWindow,
  parseTimeOption,
} from "@/lib/opening-hours";
import {
  combineDateAndTime,
  todayIsoDate,
  WEB_BOOKING_DURATION_MINUTES,
} from "@/lib/slots";
import { MonthCalendar } from "@/components/month-calendar";
import { ClockTimePicker } from "@/components/clock-time-picker";
import { useDayHours } from "@/lib/use-day-hours";
import { probeGate, usePaymentsGate } from "@/lib/payments/client";
import {
  Alert,
  BrandHeader,
  Icon,
  ROOM_ACCENTS,
  RoomTile,
  RoomVisual,
  SectionTitle,
} from "@/components/ui";
import type { RoomKey } from "@/generated/prisma/client";
import { LegalPolicyNotice } from "@/components/legal/legal-text";

type BusyInterval = {
  startTime: string;
  endTime: string;
  room: { key: RoomKey; name: string };
};

const durationMinutes = WEB_BOOKING_DURATION_MINUTES;
// בשעון מוצגות שעות עגולות בלבד (בלי דקות); אלו שאינן זמינות לפי שעות הפעילות של המסלול מוצגות מוחלשות
const CLOCK_STEP_MINUTES = 60;
const MIN_START_MINUTES = 0;
const MAX_START_MINUTES = 24 * 60 - durationMinutes;
const DEFAULT_START_TIME = formatMinutes(8 * 60);
function isValidStart(t: string) {
  const total = parseTimeOption(t);
  return (
    /^\d{2}:\d{2}$/.test(t) &&
    total >= MIN_START_MINUTES &&
    total <= MAX_START_MINUTES &&
    total % CLOCK_STEP_MINUTES === 0
  );
}
const LAST_SELECTION_KEY = "booking:lastSelection";

type StoredSelection = {
  date: string;
  roomKey: RoomKey;
  startTime: string;
  notes?: string;
};

export default function BookingPage() {
  const router = useRouter();
  // שער זרימת התשלום: סגור כברירת מחדל (באתר החי תמיד סגור); כשסגור ההזמנה פועלת בדיוק כמו קודם
  const paymentsGate = usePaymentsGate();
  // משמרות קבועות: הקישור מופיע רק כשהשער פתוח (באתר החי הנתיב מחזיר 404) ורק ללקוח מחובר
  const [shiftsOpen, setShiftsOpen] = useState(false);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/shifts")
      .then((res) => {
        if (!cancelled) setShiftsOpen(res.status === 200);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  const [roomKey, setRoomKeyState] = useState<RoomKey>("ROOM1");
  const [date, setDate] = useState(todayIsoDate());
  const [startTime, setStartTimeState] = useState(DEFAULT_START_TIME);
  // שעת סיום: ההזמנה באתר היא לשעה אחת, ולכן שינוי שעת ההתחלה מזיז אותה אוטומטית (אפשר לשנות אותה ידנית אחר כך)
  const [endTime, setEndTime] = useState(
    formatMinutes(parseTimeOption(DEFAULT_START_TIME) + durationMinutes),
  );
  // בחירת קליניקה אוטומטית: sig = התאריך והשעות שעבורם אומתה הבחירה; שינוי בהם מבטל את תוקפה
  const [autoPick, setAutoPick] = useState<{ roomKey: RoomKey; sig: string; stale?: boolean } | null>(null);
  const [autoSearching, setAutoSearching] = useState(false);
  const [autoError, setAutoError] = useState<string | null>(null);
  const autoRequestRef = useRef(0);

  function setStartTime(value: string) {
    setStartTimeState(value);
    if (isValidStart(value))
      setEndTime(formatMinutes(parseTimeOption(value) + durationMinutes));
  }
  // בחירה ידנית של קליניקה גוברת על הבחירה האוטומטית ומנקה את מצבה
  function setRoomKey(key: RoomKey) {
    setRoomKeyState(key);
    setAutoPick(null);
    setAutoError(null);
  }
  const [notes, setNotes] = useState("");
  // ערכים גולמיים של הזנה ידנית; null = מציגים את הבחירה הנוכחית (מהלוח / מהרשת)
  const [dateDraft, setDateDraft] = useState<string | null>(null);

  const [busy, setBusy] = useState<BusyInterval[]>([]);
  const [loadingBusy, setLoadingBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // חסר פרט פרופיל שחוסם הזמנה (כולל מגדר, שאינו מוזכר כאן בשם — ראו "אין להחזיר כיתובים על בנים/בנות")
  const [profileIncomplete, setProfileIncomplete] = useState(false);

  // restore the last date/room/time the user had selected, instead of always resetting to today
  useEffect(() => {
    const raw = window.localStorage.getItem(LAST_SELECTION_KEY);
    if (!raw) return;
    try {
      const stored = JSON.parse(raw) as Partial<StoredSelection>;
      /* eslint-disable react-hooks/set-state-in-effect -- one-time restore from localStorage after mount; reading storage during render would break SSR hydration */
      if (stored.date && stored.date >= todayIsoDate()) setDate(stored.date);
      if (stored.roomKey && ROOM_KEYS.includes(stored.roomKey))
        setRoomKeyState(stored.roomKey);
      if (stored.startTime && isValidStart(stored.startTime)) {
        setStartTimeState(stored.startTime);
        setEndTime(formatMinutes(parseTimeOption(stored.startTime) + durationMinutes));
      }
      if (stored.notes) setNotes(stored.notes);
      /* eslint-enable react-hooks/set-state-in-effect */
    } catch {
      // ignore corrupt storage
    }
  }, []);

  // skip the very first commit: at that point state still holds the pre-restore defaults
  // (the restore effect's setState calls above haven't flushed into this closure yet), so
  // persisting here would immediately overwrite the stored selection with those defaults.
  const hasMountedRef = useRef(false);
  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    const selection: StoredSelection = { date, roomKey, startTime, notes };
    window.localStorage.setItem(LAST_SELECTION_KEY, JSON.stringify(selection));
  }, [date, roomKey, startTime, notes]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading flag for a client-side fetch triggered by date/room changes
    setLoadingBusy(true);
    setError(null);
    fetch(`/api/appointments/day?date=${date}&roomKey=${roomKey}`)
      .then((res) => res.json())
      .then((data) => setBusy(Array.isArray(data) ? data : []))
      .catch(() => setBusy([]))
      .finally(() => setLoadingBusy(false));
  }, [date, roomKey]);

  // שעות הפעילות ליום הנבחר — אותו מקור נתונים שבו משתמש השרת לאימות
  const { day: dayHours, userTrack } = useDayHours(date);

  const track = userTrack; // מסלול המשתמש המחובר (לפי המגדר שלו); בלעדיו מוצגים כל החלונות
  const isToday = date === todayIsoDate();
  const unavailableReason = (startMinutes: number): string | null => {
    if (!dayHours) return "טוען שעות פעילות...";
    if (isToday) {
      const now = new Date();
      if (startMinutes < now.getHours() * 60 + now.getMinutes())
        return "השעה כבר עברה";
    }
    const reason = explainUnavailable(
      dayHours,
      startMinutes,
      startMinutes + durationMinutes,
      track ?? undefined,
    );
    return reason ? "המועד אינו זמין להזמנה" : null;
  };
  const selectedReason = unavailableReason(parseTimeOption(startTime));
  const dayWindows = dayHours?.windows ?? [];
  // רק המועדים הפנויים עבור המשתמש (לפי המסלול שלו) — בלי לחשוף את החלוקה הפנימית
  const availableWindows = dayWindows.filter((w) =>
    activityMatches(w.activity, track ?? undefined),
  );

  const endTimeLabel = endTime;
  const rangeError: string | null = !isValidStart(startTime)
    ? "בחרו שעת התחלה תקינה"
    : parseTimeOption(endTime) <= parseTimeOption(startTime)
      ? "שעת הסיום חייבת להיות אחרי שעת ההתחלה"
      : parseTimeOption(endTime) - parseTimeOption(startTime) !== durationMinutes
        ? "ניתן להזמין קליניקה לשעה אחת בלבד"
        : null;
  const autoSig = `${date}|${startTime}|${endTime}`;
  // בחירה אוטומטית שהתאריך/השעות שלה השתנו מאז: אינה מאומתת עוד, וההזמנה נחסמת עד לחיפוש מחדש
  const autoStale = autoPick !== null && (autoPick.stale === true || autoPick.sig !== autoSig);
  // ביטול התוקף קבוע: חזרה לאותם תאריך ושעות אינה מחזירה אותו, וצריך לחפש מחדש (ייתכן שהקליניקה כבר נתפסה)
  if (autoPick && !autoPick.stale && autoPick.sig !== autoSig) {
    setAutoPick({ ...autoPick, stale: true });
  }
  const autoHintId = "auto-clinic-hint";
  const conflict = useMemo(() => {
    const start = combineDateAndTime(date, startTime);
    const end = new Date(start.getTime() + durationMinutes * 60000);
    return busy.some(
      (b) => start < new Date(b.endTime) && end > new Date(b.startTime),
    );
  }, [busy, date, startTime]);

  const dateDraftInvalid =
    dateDraft !== null && (!dateDraft || dateDraft < todayIsoDate());

  const autoReady =
    !dateDraftInvalid && !rangeError && selectedReason === null && !autoSearching;
  const autoDisabledReason = dateDraftInvalid
    ? "הזינו תאריך תקין מהיום ואילך"
    : (rangeError ?? (selectedReason !== null ? `אי אפשר לחפש: ${selectedReason}` : null));

  function handleManualDate(value: string) {
    setDateDraft(value);
    if (value && value >= todayIsoDate()) setDate(value);
  }

  // בחירה בלבד: השרת מחפש קליניקה פנויה ומחזיר את שמה. לא נוצרת הזמנה, החזקה או חיוב
  async function handleAutoPick() {
    if (!autoReady) return;
    const requestId = ++autoRequestRef.current;
    const sig = autoSig;
    setAutoSearching(true);
    setAutoError(null);
    setAutoPick(null);
    setError(null);
    try {
      const start = combineDateAndTime(date, startTime);
      const end = combineDateAndTime(date, endTime);
      const res = await fetch("/api/appointments/auto-clinic", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          startTime: start.toISOString(),
          endTime: end.toISOString(),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (requestId !== autoRequestRef.current) return; // תשובה ישנה: התאריך/השעות כבר השתנו
      if (res.status === 401) {
        router.push(`/login?callbackUrl=${encodeURIComponent("/booking")}`);
        return;
      }
      if (data.code === "PROFILE_INCOMPLETE") {
        router.push(`/complete-profile?next=${encodeURIComponent("/booking")}`);
        return;
      }
      if (data.code === "NOT_APPROVED") {
        router.push("/account-status");
        return;
      }
      if (!res.ok || !ROOM_KEYS.includes(data.roomKey)) {
        setAutoError(
          data.error ?? "לא הצלחנו לחפש קליניקה פנויה, נסו שוב",
        );
        return;
      }
      setRoomKeyState(data.roomKey);
      setAutoPick({ roomKey: data.roomKey, sig });
    } catch {
      if (requestId === autoRequestRef.current)
        setAutoError("שגיאה בלתי צפויה בחיפוש, נסו שוב");
    } finally {
      if (requestId === autoRequestRef.current) setAutoSearching(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setProfileIncomplete(false);
    setSubmitting(true);

    const start = combineDateAndTime(date, startTime);
    const end = new Date(start.getTime() + durationMinutes * 60000);

    try {
      // כשהשער פתוח (סביבת פיתוח): יוצרים החזקה ל-10 דקות ועוברים לתשלום. ההזמנה מאושרת רק אחרי אימות בשרת
      const paymentsOn = paymentsGate.loaded
        ? paymentsGate.enabled
        : await probeGate();
      const res = await fetch(
        paymentsOn ? "/api/payments/holds" : "/api/appointments",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomKey,
            startTime: start.toISOString(),
            endTime: end.toISOString(),
            notes,
          }),
        },
      );
      const data = await res.json();

      // הבחירה כבר נשמרת ב-localStorage, ולכן היא תשוחזר בחזרה לעמוד זה
      if (res.status === 401) {
        router.push(`/login?callbackUrl=${encodeURIComponent("/booking")}`);
        return;
      }
      if (data.code === "ACCOUNT_SETUP_PENDING") {
        // הגדרה פנימית שמנהל משלים; הלקוח אינו יכול להשלים אותה בעצמו, ולכן מציגים הודעה בלי להפנות לטופס
        setProfileIncomplete(true);
        setSubmitting(false);
        return;
      }
      if (data.code === "PROFILE_INCOMPLETE") {
        router.push(`/complete-profile?next=${encodeURIComponent("/booking")}`);
        return;
      }
      if (data.code === "NOT_APPROVED") {
        router.push("/account-status");
        return;
      }

      if (!res.ok) {
        setError(data.error ?? "שגיאה בהזמנת הקליניקה");
        setSubmitting(false);
        return;
      }

      if (paymentsOn) {
        router.push(`/booking/checkout/${data.appointmentId}`);
        return;
      }

      setSuccess(true);
      setTimeout(() => router.push("/booking/my"), 1200);
    } catch {
      setError("שגיאה בלתי צפויה, נסה שוב");
      setSubmitting(false);
    }
  }

  return (
    <div className="w-full">
      <BrandHeader
        eyebrow="הזמנת חדר"
        title="הזמנת קליניקה"
        subtitle="בחרו חדר, תאריך ושעה — ואנחנו נדאג לשאר"
      >
        <ol className="hidden md:flex items-center gap-2 text-xs text-white/70">
          {["חדר", "תאריך", "שעה"].map((step, i) => (
            <li key={step} className="flex items-center gap-2">
              <span className="w-6 h-6 rounded-full border border-bronze-300/50 text-bronze-200 flex items-center justify-center tabular-nums">
                {i + 1}
              </span>
              {step}
              {i < 2 && <span className="w-5 h-px bg-white/25" />}
            </li>
          ))}
        </ol>
      </BrandHeader>

      {shiftsOpen && (
        <Link
          href="/profile/shifts"
          className="card card-hover flex items-center gap-4 p-4 mb-6"
          data-testid="shifts-banner"
        >
          <span className="w-11 h-11 rounded-2xl bg-linear-to-b from-brand-50 to-brand-100 text-brand-600 ring-1 ring-brand-100 flex items-center justify-center shrink-0">
            <Icon name="calendar" className="w-5 h-5" />
          </span>
          <span className="flex-1">
            <span className="block font-display font-bold text-stone-900">
              ססיה: 12 מפגשים קבועים
            </span>
            <span className="block text-sm text-stone-500">
              אותו חדר, אותו יום ואותן שעות בכל שבוע, 12 מפגשים. למחירון
              ולהזמנה
            </span>
          </span>
          <Icon name="chevronLeft" className="w-5 h-5 text-stone-400" />
        </Link>
      )}

      <form onSubmit={handleSubmit} className="space-y-6">
        <section className="card p-5 sm:p-8">
          <SectionTitle index="01" hint="בחרו את החלל המתאים לפגישה">
            בחירת חדר
          </SectionTitle>
          <div className="mb-5 rounded-2xl bg-cream-50 ring-1 ring-cream-200 p-4 sm:p-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <p className="text-sm text-stone-600">
                בחרו תאריך ושעות בהמשך העמוד, ונבחר עבורכם קליניקה פנויה:
                <span className="block font-semibold text-stone-800 tabular-nums">
                  {new Date(`${date}T00:00:00`).toLocaleDateString("he-IL", {
                    weekday: "long",
                    day: "numeric",
                    month: "numeric",
                  })}
                  {" · "}
                  <span dir="ltr">
                    {startTime}–{endTime}
                  </span>
                </span>
              </p>
              <button
                type="button"
                onClick={handleAutoPick}
                disabled={!autoReady}
                aria-busy={autoSearching}
                aria-describedby={autoHintId}
                data-testid="auto-clinic-button"
                className="btn btn-secondary justify-center"
              >
                {autoSearching ? (
                  <>
                    <span
                      aria-hidden="true"
                      className="w-4 h-4 rounded-full border-2 border-brand-200 border-t-brand-600 animate-spin"
                    />
                    מחפש קליניקה פנויה...
                  </>
                ) : (
                  <>
                    <Icon name="search" className="w-4 h-4" />
                    בחרו עבורי קליניקה פנויה
                  </>
                )}
              </button>
            </div>
            <div id={autoHintId} className="mt-3 text-sm" aria-live="polite">
              {autoSearching ? (
                <p role="status" className="text-stone-500">
                  בודקים אילו קליניקות פנויות...
                </p>
              ) : autoError ? (
                <p role="alert" className="text-red-600 font-semibold" data-testid="auto-clinic-error">
                  {autoError}
                </p>
              ) : autoStale ? (
                <p role="alert" className="text-amber-700 font-semibold" data-testid="auto-clinic-stale">
                  התאריך או השעות השתנו, ולכן הבחירה האוטומטית אינה תקפה. לחצו שוב על
                  ״בחרו עבורי קליניקה פנויה״ או בחרו קליניקה ידנית.
                </p>
              ) : autoPick ? (
                <p role="status" className="text-emerald-700 font-semibold" data-testid="auto-clinic-success">
                  נמצאה קליניקה פנויה: {ROOM_LABELS[autoPick.roomKey]}. הבחירה סומנה
                  למטה, ואפשר לשנות אותה ידנית. טרם נקבעה הזמנה.
                </p>
              ) : !autoReady && autoDisabledReason ? (
                <p className="text-stone-500">{autoDisabledReason}</p>
              ) : (
                <p className="text-stone-500">
                  הבחירה אינה שומרת את החדר; ההזמנה נקבעת רק בלחיצה על הכפתור
                  בסוף העמוד.
                </p>
              )}
            </div>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4">
            {ROOM_KEYS.map((key) => {
              const active = roomKey === key;
              return (
                <button
                  type="button"
                  key={key}
                  onClick={() => setRoomKey(key)}
                  aria-pressed={active}
                  className={`group relative overflow-hidden rounded-[1.25rem] border bg-white text-right transition-all duration-200 cursor-pointer ${
                    active
                      ? "border-brand-600 ring-4 ring-brand-600/10 shadow-lift -translate-y-0.5"
                      : "border-cream-200 shadow-soft hover:-translate-y-0.5 hover:border-bronze-300 hover:shadow-lift"
                  }`}
                >
                  <RoomVisual roomKey={key} className="h-24 sm:h-28" />
                  <span
                    className={`absolute top-3 left-3 w-6 h-6 rounded-full flex items-center justify-center transition-all ${
                      active
                        ? "bg-brand-600 text-white shadow-brand scale-100"
                        : "bg-white/80 ring-1 ring-cream-300 text-transparent scale-90"
                    }`}
                  >
                    <Icon name="check" className="w-3.5 h-3.5" />
                  </span>
                  <span className="flex items-center justify-between gap-2 px-4 py-3.5">
                    <span
                      className={`font-display text-base font-bold ${active ? "text-brand-800" : "text-stone-800"}`}
                    >
                      {ROOM_LABELS[key]}
                    </span>
                    <span
                      className={`w-2 h-2 rounded-full shrink-0 ${ROOM_ACCENTS[key].dot}`}
                    />
                  </span>
                  <span
                    className={`absolute inset-x-0 bottom-0 h-0.5 transition-opacity ${
                      active
                        ? "bg-linear-to-l from-brand-500 via-bronze-400 to-brand-500 opacity-100"
                        : "opacity-0"
                    }`}
                  />
                </button>
              );
            })}
          </div>
          {roomKey === "ROOM1_2" && (
            <p className="flex items-start gap-2 text-xs text-bronze-700 bg-bronze-50 ring-1 ring-bronze-100 rounded-xl px-3.5 py-2.5 mt-4">
              <Icon name="sparkle" className="w-4 h-4 shrink-0" />
              שים לב: הזמנת חדר 1+2 חוסמת גם את חדר 1 וגם את חדר 2 בטווח הזמן
              שנבחר.
            </p>
          )}
        </section>

        <div className="grid md:grid-cols-2 gap-6">
          <section className="card p-5 sm:p-8">
            <SectionTitle index="02" hint="ימים שעברו אינם זמינים">
              תאריך
            </SectionTitle>
            <div className="mb-4">
              <label htmlFor="booking-date" className="field-label">
                הזנה ידנית של תאריך
              </label>
              <input
                id="booking-date"
                type="date"
                value={dateDraft ?? date}
                min={todayIsoDate()}
                onChange={(e) => handleManualDate(e.target.value)}
                onBlur={() => setDateDraft(null)}
                aria-invalid={dateDraftInvalid || undefined}
                aria-describedby={dateDraftInvalid ? "booking-date-error" : undefined}
                className="field"
              />
              {dateDraftInvalid && (
                <p id="booking-date-error" role="alert" className="text-xs text-red-600 mt-1.5">
                  הזינו תאריך תקין מהיום ואילך
                </p>
              )}
            </div>
            <div className="rounded-2xl bg-cream-50 ring-1 ring-cream-200 p-4 sm:p-5">
              <MonthCalendar
                value={date}
                onChange={(d) => {
                  setDateDraft(null);
                  setDate(d);
                }}
                minDate={todayIsoDate()}
              />
            </div>
          </section>

          <div className="space-y-6">
            <section className="card p-5 sm:p-8">
              <SectionTitle
                index="03"
                hint="ההזמנה היא לשעה אחת · התנגשות עם הזמנה קיימת תוצג בסיכום למטה"
                aside={
                  loadingBusy && (
                    <span role="status" className="flex items-center gap-1.5 text-xs text-stone-400">
                      <span className="w-3 h-3 rounded-full border-2 border-brand-200 border-t-brand-600 animate-spin" />
                      בודק זמינות...
                    </span>
                  )
                }
              >
                שעת התחלה
              </SectionTitle>
              <div
                className="mb-5 text-sm rounded-xl bg-cream-50 ring-1 ring-cream-200 px-3.5 py-3 space-y-2"
                aria-live="polite"
              >
                <p className="font-semibold text-stone-600">
                  שעות פעילות ביום זה:
                </p>
                {!dayHours ? (
                  <p className="text-stone-500">טוען...</p>
                ) : availableWindows.length === 0 ? (
                  <p className="text-red-600">אין מועדים פנויים ביום זה</p>
                ) : (
                  <ul className="space-y-1.5">
                    {availableWindows.map((w, i) => (
                      <li
                        key={i}
                        className="flex flex-wrap items-baseline justify-between gap-x-3 text-stone-800"
                      >
                        <span className="tabular-nums font-semibold" dir="ltr">
                          {formatWindow(w)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-xs text-stone-500">
                  {userTrack === null
                    ? "התחברו כדי להזמין — יוצגו לך השעות הפנויות עבורך."
                    : "שעות שעברו אינן זמינות לבחירה."}
                </p>
              </div>
              <ClockTimePicker
                id="booking-time"
                inline
                label="בחירת שעת התחלה"
                value={startTime}
                onChange={setStartTime}
                minMinutes={MIN_START_MINUTES}
                maxMinutes={MAX_START_MINUTES}
                stepMinutes={CLOCK_STEP_MINUTES}
                hoursOnly
                unavailable={(m) => unavailableReason(m) !== null}
              />
              <div className="mt-5">
                <label htmlFor="booking-end-time" className="field-label">
                  שעת סיום
                </label>
                <select
                  id="booking-end-time"
                  value={endTime}
                  onChange={(e) => setEndTime(e.target.value)}
                  aria-invalid={rangeError !== null || undefined}
                  aria-describedby={rangeError ? "booking-end-time-error" : undefined}
                  className="field"
                  dir="ltr"
                >
                  {Array.from({ length: 24 }, (_, i) => formatMinutes((i + 1) * 60)).map(
                    (t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ),
                  )}
                </select>
                {rangeError && (
                  <p id="booking-end-time-error" role="alert" className="text-xs text-red-600 mt-1.5">
                    {rangeError}
                  </p>
                )}
              </div>
            </section>
          </div>
        </div>

        <section className="card p-5 sm:p-8">
          <label htmlFor="booking-notes" className="field-label">
            הערות <span className="font-normal text-stone-400">(לא חובה)</span>
          </label>
          <textarea
            id="booking-notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            className="field"
          />
        </section>

        <LegalPolicyNotice kind="booking" />

        {profileIncomplete && (
          <Alert tone="error">
            החשבון שלך עדיין בהגדרה. יש לפנות להנהלה להשלמת ההגדרה לפני הזמנה.
          </Alert>
        )}
        {error && <Alert tone="error">{error}</Alert>}
        {success && (
          <Alert tone="success">
            ההזמנה נקבעה בהצלחה! מעביר אותך להזמנות שלי...
          </Alert>
        )}

        <div data-a11y-avoid-fab="" className="sticky bottom-3 z-10 panel-brand rounded-[1.5rem] p-4 sm:px-7 sm:py-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <RoomTile roomKey={roomKey} className="hidden sm:flex w-12 h-12" />
            <div className="min-w-0">
              <p className="text-xs text-bronze-200 tracking-wide truncate">
                {ROOM_LABELS[roomKey]} ·{" "}
                {new Date(`${date}T00:00:00`).toLocaleDateString("he-IL", {
                  weekday: "long",
                  day: "numeric",
                  month: "numeric",
                })}
              </p>
              <p className="font-display text-2xl font-bold tabular-nums">
                {startTime} – {endTimeLabel}
              </p>
              {conflict && (
                <p className="text-sm text-red-200 font-semibold">
                  השעה מתנגשת עם הזמנה קיימת
                </p>
              )}
              {!conflict && dayHours && selectedReason && (
                <p className="text-sm text-red-200 font-semibold">
                  לא ניתן להזמין קליניקה – {selectedReason}
                </p>
              )}
            </div>
          </div>
          <button
            type="submit"
            disabled={
              submitting ||
              conflict ||
              dateDraftInvalid ||
              selectedReason !== null ||
              rangeError !== null ||
              autoStale
            }
            className="btn btn-bronze px-8! py-3! text-base!"
          >
            {submitting
              ? paymentsGate.enabled
                ? "שומר את החדר..."
                : "קובע קליניקה..."
              : paymentsGate.enabled
                ? "המשך לתשלום"
                : "הזמנת קליניקה"}
            {!submitting && <Icon name="arrowLeft" className="w-4 h-4" />}
          </button>
        </div>
      </form>
    </div>
  );
}
