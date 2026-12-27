"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { renderMessage } from "@/lib/booking-messages";
import {
  activityMatches,
  formatMinutes,
  formatWindow,
  parseTimeOption,
} from "@/lib/opening-hours";
import {
  combineDateAndTime,
  DEFAULT_WEB_DURATION_MINUTES,
  isWebDuration,
  todayIsoDate,
} from "@/lib/slots";
import {
  activeRoomsBusy,
  availableDurations,
  bookingBlockReason,
  defaultStartMinutes,
  overlapsBusy,
  roomBusyOf,
  startTimeReason,
  timeBlockReason,
} from "@/lib/booking-availability";
import { MonthCalendar } from "@/components/month-calendar";
import { ClockTimePicker } from "@/components/clock-time-picker";
import { useDayHours } from "@/lib/use-day-hours";
import { durationText, probeGate, shekel, usePaymentsGate } from "@/lib/payments/client";
import { OwnHoldCard, useOwnHold } from "@/components/payments/own-hold";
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
import { EntryCodePanel, type EntryCodeOrder } from "@/components/entry-code-panel";
import { usePendingApproval, useSignedOut } from "./pending-approval";

type BusyInterval = {
  startTime: string;
  endTime: string;
  room: { key: RoomKey; name: string };
};

// בשעון מוצגות שעות עגולות בלבד (בלי דקות); אלו שאינן זמינות לפי שעות הפעילות של המסלול מוצגות מוחלשות
const CLOCK_STEP_MINUTES = 60;
const MIN_START_MINUTES = 0;
const MAX_START_MINUTES = 24 * 60 - DEFAULT_WEB_DURATION_MINUTES;
// ערך זמני לרינדור הראשון בלבד (בזמן הבנייה אין "שעה נוכחית"); מוחלף מיד בברירת המחדל לפי שעון ישראל
const INITIAL_START_TIME = formatMinutes(8 * 60);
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
// המשך נשמר רק לכרטיסייה הנוכחית בדפדפן (חזרה מהתחברות או מדף התשלום): ביקור חדש מתחיל תמיד משעה
const DURATION_KEY = "booking:duration";

/** ההזמנות שחוסמות קליניקות בתאריך (כל הקליניקות); בכשל — רשימה ריקה (השרת מאמת שוב בעת ההזמנה) */
function fetchBusy(date: string): Promise<BusyInterval[]> {
  return fetch(`/api/appointments/day?date=${date}`)
    .then((res) => res.json())
    .then((data) => (Array.isArray(data) ? (data as BusyInterval[]) : []))
    .catch(() => []);
}

/** הקליניקות המושבתות כרגע; בכשל — null, והמסך נשאר עם הידוע לו (השרת מאמת שוב בעת ההזמנה) */
function fetchInactiveRooms(): Promise<RoomKey[] | null> {
  return fetch("/api/appointments/rooms", { cache: "no-store" })
    .then((res) => res.json())
    .then((data) => (Array.isArray(data?.inactive) ? (data.inactive as RoomKey[]) : null))
    .catch(() => null);
}

type StoredSelection = {
  date: string;
  roomKey: RoomKey;
  startTime: string;
  /** true רק כשהמשתמש בחר את השעה בעצמו; ברירת מחדל שנשמרה אינה משוחזרת */
  timeChosen?: boolean;
  notes?: string;
};

export default function BookingPage() {
  const router = useRouter();
  const pendingApproval = usePendingApproval();
  const signedOut = useSignedOut();
  // שער זרימת התשלום: סגור כברירת מחדל (באתר החי תמיד סגור); כשסגור ההזמנה פועלת בדיוק כמו קודם
  const paymentsGate = usePaymentsGate();
  // השמירה הזמנית של המשתמש: אינה תפוסה עבורו, ואפשר להמשיך בה
  const { hold: ownHold, version: holdVersion, reload: reloadHold } = useOwnHold(paymentsGate.enabled && !signedOut);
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
  const [time, setTime] = useState({ value: INITIAL_START_TIME, chosen: false });
  const startTime = time.value;
  const [durationMinutes, setDurationMinutes] = useState(DEFAULT_WEB_DURATION_MINUTES);
  // איזה משני שדות הטווח השעון עורך כרגע
  const [activeField, setActiveField] = useState<"start" | "end">("start");
  // מחיר מחירון לשעה לכל קליניקה; עד הטעינה (או בכשל) לא מוצג מחיר
  const [hourlyAgorot, setHourlyAgorot] = useState<Partial<Record<RoomKey, number>>>({});
  useEffect(() => {
    let cancelled = false;
    fetch("/api/appointments/prices", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.hourlyAgorot) setHourlyAgorot(data.hourlyAgorot);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  // בחירת קליניקה אוטומטית: sig = התאריך והשעות שעבורם אומתה הבחירה; שינוי בהם מבטל את תוקפה
  const [autoPick, setAutoPick] = useState<{ roomKey: RoomKey; sig: string; stale?: boolean } | null>(null);
  const [autoSearching, setAutoSearching] = useState(false);
  const [autoError, setAutoError] = useState<{ text: string; sig: string } | null>(null);
  const autoRequestRef = useRef(0);

  function setStartTime(value: string) {
    setTime({ value, chosen: true });
  }
  function setDuration(minutes: number) {
    setDurationMinutes(minutes);
    setError(null);
    window.sessionStorage.setItem(DURATION_KEY, String(minutes));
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

  // תפוסת כל הקליניקות, יחד עם התאריך שאליו היא שייכת; עד שנטענה אין לדעת אם נשאר מקום
  const [dayBusy, setDayBusy] = useState<{ date: string; list: BusyInterval[] } | null>(null);
  // עולה אחרי שהשרת דחה הזמנה, כדי לטעון תפוסה מעודכנת
  const [busyVersion, setBusyVersion] = useState(0);
  const [loadingBusy, setLoadingBusy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  // הזמנה ישירה שאושרה: מסך האישור הראשוני עם קוד הכניסה
  const [confirmedOrder, setConfirmedOrder] = useState<EntryCodeOrder | null>(null);
  const leaveAfterSuccess = useCallback(() => {
    setTimeout(() => router.push("/booking/my"), 1200);
  }, [router]);
  // חסר פרט פרופיל שחוסם הזמנה (כולל מגדר, שאינו מוזכר כאן בשם — ראו "אין להחזיר כיתובים על בנים/בנות")
  const [profileIncomplete, setProfileIncomplete] = useState(false);

  // restore the last date/room/time the user had selected, instead of always resetting to today
  useEffect(() => {
    const storedDuration = Number(window.sessionStorage.getItem(DURATION_KEY));
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore from storage after mount
    if (isWebDuration(storedDuration)) setDurationMinutes(storedDuration);
    const raw = window.localStorage.getItem(LAST_SELECTION_KEY);
    if (!raw) return;
    try {
      const stored = JSON.parse(raw) as Partial<StoredSelection>;
      if (stored.date && stored.date >= todayIsoDate()) setDate(stored.date);
      if (stored.roomKey && ROOM_KEYS.includes(stored.roomKey))
        setRoomKeyState(stored.roomKey);
      // משוחזרת רק שעה שהמשתמש בחר, שטרם עברה בתאריך שנשמר (למשל בחזרה ממסך ההתחברות)
      if (
        stored.timeChosen &&
        stored.date &&
        stored.startTime &&
        isValidStart(stored.startTime) &&
        combineDateAndTime(stored.date, stored.startTime) > new Date()
      )
        setTime({ value: stored.startTime, chosen: true });
      if (stored.notes) setNotes(stored.notes);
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
    const selection: StoredSelection = { date, roomKey, startTime: time.value, timeChosen: time.chosen, notes };
    window.localStorage.setItem(LAST_SELECTION_KEY, JSON.stringify(selection));
  }, [date, roomKey, time, notes]);

  useEffect(() => {
    let cancelled = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading flag for a client-side fetch triggered by date/room changes
    setLoadingBusy(true);
    fetchBusy(date).then((data) => {
      if (cancelled) return;
      setDayBusy({ date, list: data });
      setLoadingBusy(false);
    });
    return () => {
      cancelled = true;
    };
  }, [date, roomKey, holdVersion, busyVersion]);
  useEffect(() => {
    setError(null);
  }, [date, roomKey, holdVersion]);

  // שעות הפעילות ליום הנבחר — אותו מקור נתונים שבו משתמש השרת לאימות
  const { day: dayHours, userTrack } = useDayHours(date);

  const track = userTrack; // מסלול המשתמש המחובר (לפי המגדר שלו); בלעדיו מוצגים כל החלונות

  // ברירת המחדל נקבעת רק בכניסה, בהחלפת תאריך ובטעינת שעות הפעילות — כדי שהשעה לא תזוז מעצמה בזמן מילוי הטופס.
  // אחרי בחירה ידנית אינה נקבעת עוד
  useEffect(() => {
    const value = formatMinutes(
      defaultStartMinutes({ date, day: dayHours, track: track ?? undefined, now: new Date() }),
    );
    // eslint-disable-next-line react-hooks/set-state-in-effect -- depends on the current time, which must not be read while prerendering
    setTime((current) => (current.chosen || current.value === value ? current : { value, chosen: false }));
  }, [date, dayHours, track]);
  const dayContext = { date, day: dayHours, track: track ?? undefined, now: new Date() };
  // השעון מציג שעות התחלה שאפשר להזמין לשעה לפחות; המשכים הארוכים נבדקים בבורר המשך
  const unavailableReason = (startMinutes: number) => startTimeReason(dayContext, startMinutes);
  const slotContext = { ...dayContext, durationMinutes };
  const startMinutes = parseTimeOption(startTime);
  const loadedBusy = dayBusy?.date === date ? dayBusy.list : null;
  const roomBusy = loadedBusy && roomBusyOf(loadedBusy, roomKey);
  // סטטוס הקליניקות נטען מחדש בכל החלפת קליניקה או תאריך, ואחרי שהשרת דחה הזמנה כי הקליניקה אינה זמינה
  const [inactiveRooms, setInactiveRooms] = useState<RoomKey[]>([]);
  const [roomStatusVersion, setRoomStatusVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetchInactiveRooms().then((keys) => {
      if (!cancelled && keys) setInactiveRooms(keys);
    });
    return () => {
      cancelled = true;
    };
  }, [date, roomKey, roomStatusVersion]);
  const roomInactive = inactiveRooms.includes(roomKey);
  const roomsBusy = loadedBusy && ROOM_KEYS.map((key) => ({ key, busy: roomBusyOf(loadedBusy, key) }));

  const blockReason = timeBlockReason({
    ...slotContext,
    startMinutes,
    roomBusy,
    otherRoomsBusy: roomsBusy && activeRoomsBusy(roomsBusy.filter((r) => r.key !== roomKey), inactiveRooms),
  });
  // משך שאפשר לבחור: בשעות הפעילות והמסלול, ויש קליניקה פעילה אחת לפחות פנויה לכל אורכו
  const durations = availableDurations(dayContext, startMinutes, roomsBusy && activeRoomsBusy(roomsBusy, inactiveRooms));
  // בשעה הזו יש מקום לשעה אבל לא למשך שנבחר: מפנים לקיצור המשך
  const selectedReason =
    durationMinutes > DEFAULT_WEB_DURATION_MINUTES && !durations.includes(durationMinutes) && durations.includes(DEFAULT_WEB_DURATION_MINUTES)
      ? renderMessage("DURATION_UNAVAILABLE")
      : blockReason;
  const takenRooms = new Set(
    (roomsBusy ?? []).filter((r) => overlapsBusy(date, startMinutes, r.busy, durationMinutes)).map((r) => r.key),
  );
  const listPrice = hourlyAgorot[roomKey] === undefined ? null : (hourlyAgorot[roomKey] * durationMinutes) / 60;
  const dayWindows = dayHours?.windows ?? [];
  // רק המועדים הפנויים עבור המשתמש (לפי המסלול שלו) — בלי לחשוף את החלוקה הפנימית
  const availableWindows = dayWindows.filter((w) =>
    activityMatches(w.activity, track ?? undefined),
  );

  // שעת הסיום נגזרת משעת ההתחלה ומהמשך. חצות מוצגת 24:00 (ובשעון היא 00)
  const endTime = formatMinutes(((startMinutes + durationMinutes - 1) % (24 * 60)) + 1);
  const endClockValue = formatMinutes((startMinutes + durationMinutes) % (24 * 60));
  const durationToEnd = (clockMinutes: number) => (clockMinutes || 24 * 60) - startMinutes;
  // שעת התחלה חדשה מתחילה תמיד משעה אחת
  function pickStart(value: string) {
    if (value !== startTime) setDuration(DEFAULT_WEB_DURATION_MINUTES);
    setStartTime(value);
  }
  const rangeError: string | null = isValidStart(startTime) ? null : renderMessage("SELECT_VALID_START");
  const autoSig = `${date}|${startTime}|${endTime}`;
  // בחירה אוטומטית שהתאריך/השעות שלה השתנו מאז: אינה מאומתת עוד, וההזמנה נחסמת עד לחיפוש מחדש
  const autoStale = autoPick !== null && (autoPick.stale === true || autoPick.sig !== autoSig);
  // ביטול התוקף קבוע: חזרה לאותם תאריך ושעות אינה מחזירה אותו, וצריך לחפש מחדש (ייתכן שהקליניקה כבר נתפסה)
  if (autoPick && !autoPick.stale && autoPick.sig !== autoSig) {
    setAutoPick({ ...autoPick, stale: true });
  }
  const autoHintId = "auto-clinic-hint";
  const conflict = useMemo(
    () => overlapsBusy(date, parseTimeOption(startTime), dayBusy?.date === date ? roomBusyOf(dayBusy.list, roomKey) : [], durationMinutes),
    [dayBusy, date, roomKey, startTime, durationMinutes],
  );

  const dateDraftInvalid =
    dateDraft !== null && (!dateDraft || dateDraft < todayIsoDate());

  const autoReady =
    !dateDraftInvalid && !rangeError && selectedReason === null && !autoSearching;
  // חיפוש אוטומטי שנכשל תקף רק לאותם תאריך ושעות שבהם בוצע
  const autoErrorText = autoError && autoError.sig === autoSig ? autoError.text : null;
  // הבחירה במסך היא בדיוק המועד השמור: ממשיכים בהזמנה הקיימת (גם אם שעת ההתחלה הגיעה בינתיים)
  const resumeHold =
    ownHold !== null &&
    ownHold.room === roomKey &&
    !dateDraftInvalid &&
    rangeError === null &&
    combineDateAndTime(date, startTime).getTime() === Date.parse(ownHold.startTime) &&
    Date.parse(ownHold.endTime) - Date.parse(ownHold.startTime) === durationMinutes * 60000
      ? ownHold
      : null;
  // כל הודעות מניעת ההזמנה מוצגות במקום אחד: הסרגל התחתון (ומקושרות אליו ב-aria-describedby). סדר הקדימויות: bookingBlockReason
  const submitBlockReason = resumeHold ? null : bookingBlockReason({
    signedOut,
    pendingApproval,
    roomInactive,
    dateDraftInvalid,
    timeReason: selectedReason,
    rangeError,
    autoStale,
    autoErrorText,
    conflict,
    profileIncomplete,
    error,
  });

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
      const end = new Date(start.getTime() + durationMinutes * 60000);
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
        if (data.code === "EMAIL_NOT_VERIFIED") {
          router.push("/verify-email");
          return;
        }
        setAutoError({ text: data.error ?? renderMessage("GENERIC_ERROR"), sig });
        return;
      }
      setRoomKeyState(data.roomKey);
      setAutoPick({ roomKey: data.roomKey, sig });
    } catch {
      if (requestId === autoRequestRef.current)
        setAutoError({ text: renderMessage("GENERIC_ERROR"), sig });
    } finally {
      if (requestId === autoRequestRef.current) setAutoSearching(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setProfileIncomplete(false);
    setSubmitting(true);
    // בלי בקשה חדשה: ההזמנה כבר קיימת והזמן שנותר לא מתאפס. דף התשלום מאמת את מצבה מול השרת
    if (resumeHold) {
      router.push(`/booking/checkout/${resumeHold.appointmentId}`);
      return;
    }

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
      if (data.code === "EMAIL_NOT_VERIFIED") {
        router.push("/verify-email");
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
        if (data.code === "ROOM_UNAVAILABLE") setRoomStatusVersion((v) => v + 1);
        setError(data.error ?? renderMessage("GENERIC_ERROR"));
        setSubmitting(false);
        setBusyVersion((v) => v + 1);
        if (paymentsOn) void reloadHold();
        return;
      }

      if (paymentsOn) {
        router.push(`/booking/checkout/${data.appointmentId}`);
        return;
      }

      setSuccess(true);
      setConfirmedOrder({ kind: "BOOKING", appointmentId: data.id });
    } catch {
      setError(renderMessage("GENERIC_ERROR"));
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
              משמרת: 12 מפגשים קבועים
            </span>
            <span className="block text-sm text-stone-500">
              אותו חדר, אותו יום ואותן שעות בכל שבוע, 12 מפגשים. למחירון
              ולהזמנה
            </span>
          </span>
          <Icon name="chevronLeft" className="w-5 h-5 text-stone-400" />
        </Link>
      )}

      {ownHold && <OwnHoldCard key={ownHold.appointmentId} hold={ownHold} onChange={() => void reloadHold()} />}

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
                aria-describedby={!autoReady && submitBlockReason ? "booking-block-reason" : autoHintId}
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
              ) : autoPick && !autoStale ? (
                <p role="status" className="text-emerald-700 font-semibold" data-testid="auto-clinic-success">
                  נמצאה קליניקה פנויה: {ROOM_LABELS[autoPick.roomKey]}. הבחירה סומנה
                  למטה, ואפשר לשנות אותה ידנית. טרם נקבעה הזמנה.
                  {listPrice !== null && autoPick.roomKey === roomKey && <> מחיר מחירון: {shekel(listPrice)}.</>}
                </p>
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
                  {takenRooms.has(key) && !inactiveRooms.includes(key) && (
                    <span className="block px-4 pb-2.5 -mt-2 text-xs text-stone-500" data-testid={`room-taken-${key}`}>
                      תפוסה בשעות שנבחרו
                    </span>
                  )}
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
                aria-describedby={dateDraftInvalid ? "booking-block-reason" : undefined}
                className="field"
              />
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
                hint="שעה עד 4 שעות רצופות באותה קליניקה · התנגשות תוצג בסיכום למטה"
                aside={
                  loadingBusy && (
                    <span role="status" className="flex items-center gap-1.5 text-xs text-stone-400">
                      <span className="w-3 h-3 rounded-full border-2 border-brand-200 border-t-brand-600 animate-spin" />
                      בודק זמינות...
                    </span>
                  )
                }
              >
                שעות ההזמנה
              </SectionTitle>
              {(!dayHours || availableWindows.length > 0) && (
                <div
                  className="mb-5 text-sm rounded-xl bg-cream-50 ring-1 ring-cream-200 px-3.5 py-3 space-y-2"
                  aria-live="polite"
                >
                  <p className="font-semibold text-stone-600">
                    שעות פעילות ביום זה:
                  </p>
                  {!dayHours ? (
                    <p className="text-stone-500">טוען...</p>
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
                  {userTrack === null && (
                    <p className="text-xs text-stone-500">
                      התחברו כדי להזמין — יוצגו לך השעות הפנויות עבורך.
                    </p>
                  )}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3 mb-4" role="group" aria-label="טווח שעות ההזמנה">
                {(
                  [
                    ["start", "שעת התחלה", startTime],
                    ["end", "שעת סיום", endTime],
                  ] as const
                ).map(([field, label, value]) => (
                  <button
                    key={field}
                    type="button"
                    onClick={() => setActiveField(field)}
                    aria-pressed={activeField === field}
                    data-testid={`time-field-${field}`}
                    className={`rounded-2xl px-3 py-2.5 text-center cursor-pointer transition-colors ${
                      activeField === field
                        ? "bg-brand-50 ring-2 ring-brand-600"
                        : "bg-white ring-1 ring-cream-300 hover:ring-bronze-300"
                    }`}
                  >
                    <span className={`block text-xs font-semibold ${activeField === field ? "text-brand-700" : "text-stone-500"}`}>
                      {label}
                    </span>
                    <span
                      dir="ltr"
                      className={`block font-display text-2xl font-bold tabular-nums ${activeField === field ? "text-brand-700" : "text-stone-700"}`}
                    >
                      {value}
                    </span>
                  </button>
                ))}
              </div>
              <ClockTimePicker
                id="booking-time"
                inline
                label={activeField === "start" ? "בחירת שעת התחלה" : "בחירת שעת סיום"}
                value={activeField === "start" ? startTime : endClockValue}
                onChange={activeField === "start" ? pickStart : (v) => setDuration(durationToEnd(parseTimeOption(v)))}
                onCommit={activeField === "start" ? () => setActiveField("end") : undefined}
                endOfDay={activeField === "end"}
                minMinutes={activeField === "start" ? MIN_START_MINUTES : 0}
                maxMinutes={activeField === "start" ? MAX_START_MINUTES : 23 * 60}
                stepMinutes={CLOCK_STEP_MINUTES}
                hoursOnly
                unavailable={
                  activeField === "start"
                    ? (m) => unavailableReason(m) !== null
                    : (m) => !durations.includes(durationToEnd(m))
                }
              />
              <p className="mt-4 text-center text-sm text-stone-600" data-testid="duration-summary">
                משך ההזמנה: <span className="font-semibold text-stone-800">{durationText(durationMinutes)}</span>
              </p>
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

        {success && (
          <Alert tone="success">
            ההזמנה ל{durationText(durationMinutes)}, בין {startTime} ל-{endTime}, נקבעה בהצלחה!{" "}
            <Link href="/booking/my" className="font-bold underline">להזמנות שלי</Link>
          </Alert>
        )}
        {confirmedOrder && <EntryCodePanel order={confirmedOrder} onEmpty={leaveAfterSuccess} />}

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
                <span dir="ltr">
                  {startTime} – {endTime}
                </span>
              </p>
              <p className="text-sm text-white/80" data-testid="booking-summary">
                {durationText(durationMinutes)}
                {listPrice !== null && <> · מחיר מחירון {shekel(listPrice)}</>}
              </p>
              {listPrice !== null && paymentsGate.enabled && (
                <p className="text-xs text-white/60">הנחות וניצול כרטיסייה מחושבים בשלב התשלום</p>
              )}
              {resumeHold && (
                <p className="mt-2 text-sm font-semibold text-bronze-200" data-testid="resume-hold">
                  {renderMessage("HOLD_RESERVED")}
                </p>
              )}
              {submitBlockReason && (
                <div id="booking-block-reason" className="mt-2">
                  <Alert variant="soft" tone="warning" surface="dark">
                    {submitBlockReason}
                    {signedOut && (
                      <>
                        {" "}
                        <Link href="/login?callbackUrl=%2Fbooking" className="font-bold no-underline hover:no-underline">
                          להתחברות
                        </Link>
                      </>
                    )}
                    {pendingApproval?.missingDetails && (
                      <Link href="/complete-profile?next=%2Fbooking" className="block underline font-semibold">
                        להשלמת הפרטים
                      </Link>
                    )}
                  </Alert>
                </div>
              )}
            </div>
          </div>
          <button
            type="submit"
            aria-describedby={submitBlockReason ? "booking-block-reason" : undefined}
            disabled={
              submitting ||
              signedOut ||
              pendingApproval !== null ||
              (!resumeHold &&
                (roomInactive || conflict || dateDraftInvalid || selectedReason !== null || rangeError !== null || autoStale))
            }
            className="btn btn-bronze px-8! py-3! text-base!"
          >
            {resumeHold
              ? "להשלמת ההזמנה"
              : submitting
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
