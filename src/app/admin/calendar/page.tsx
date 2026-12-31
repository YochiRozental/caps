"use client";

import { useEffect, useState } from "react";
import { MonthCalendar } from "@/components/month-calendar";
import { PageHeader, ROOM_ACCENTS } from "@/components/ui";
import { ActivityBadge, DayHours } from "@/components/hours-summary";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import {
  calendarRange,
  fitsOpening,
  type ActivityType,
} from "@/lib/opening-hours";
import { todayIsoDate } from "@/lib/slots";
import { useDayHours } from "@/lib/use-day-hours";
import type { RoomKey } from "@/generated/prisma/client";

type Appointment = {
  id: string;
  startTime: string;
  endTime: string;
  status: "CONFIRMED" | "CANCELLED";
  notes: string | null;
  room: { key: RoomKey; name: string };
  user: { id: string; name: string; email: string; phone: string | null };
};

const PX_PER_MINUTE = 0.9;

/** שמות קצרים למקרא החדרים בעמוד זה בלבד, כדי שיתאימו לשלושה בשורה */
const LEGEND_LABELS: Partial<Record<RoomKey, string>> = {
  WORKSHOP: "סדנאות",
  ROOM1_2: "1+2",
};

/** רקע חלון פתוח לפי מסלול; שעות מחוץ לחלונות מוצגות באפור מקווקו */
const OPEN_BAND: Record<ActivityType, string> = {
  BOYS: "bg-sky-50 border-sky-200",
  GIRLS: "bg-rose-50 border-rose-200",
  FAMILIES: "bg-emerald-50 border-emerald-200",
};
const CLOSED_BG =
  "bg-stone-100 [background-image:repeating-linear-gradient(135deg,transparent_0_6px,rgb(0_0_0/0.04)_6px_12px)]";

function parseIsoDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return { year: y, month: m - 1, day: d };
}

export default function AdminCalendarPage() {
  const [date, setDate] = useState(todayIsoDate());
  const [markedDates, setMarkedDates] = useState<Set<string>>(new Set());
  const [appointments, setAppointments] = useState<Appointment[] | null>(null);
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [showAllHours, setShowAllHours] = useState(false);

  function loadMonth(year: number, month: number) {
    fetch(`/api/admin/appointments/month?year=${year}&month=${month + 1}`)
      .then((res) => res.json())
      .then((data) => setMarkedDates(new Set(Array.isArray(data) ? data : [])));
  }

  function loadDay() {
    fetch(`/api/admin/appointments?date=${date}`)
      .then((res) => res.json())
      .then((data) => setAppointments(Array.isArray(data) ? data : []));
  }

  useEffect(() => {
    const { year, month } = parseIsoDate(date);
    loadMonth(year, month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(loadDay, [date]);

  // שעות הפעילות ליום — אותו מקור מרכזי כמו הדף הציבורי, ההזמנות והניהול
  const { day: dayHours } = useDayHours(date);

  async function handleCancel(id: string) {
    if (!confirm("לבטל את ההזמנה?")) return;
    setCancellingId(id);
    await fetch(`/api/appointments/${id}`, { method: "DELETE" });
    setCancellingId(null);
    loadDay();
  }

  const confirmed = appointments?.filter((a) => a.status === "CONFIRMED") ?? [];

  // דקות מתחילת היום של כל הזמנה (שעון הדפדפן, כמו שאר היומן) ובדיקה אם הוא מחוץ לשעות הפעילות
  const timed = confirmed.map((a) => {
    const start = new Date(a.startTime);
    const end = new Date(a.endTime);
    const startMinutes = start.getHours() * 60 + start.getMinutes();
    const endMinutes = end.getHours() * 60 + end.getMinutes();
    return {
      a,
      start,
      end,
      startMinutes,
      endMinutes,
      outside: !!dayHours && !fitsOpening(dayHours, startMinutes, endMinutes),
    };
  });
  const outsideCount = timed.filter((t) => t.outside).length;

  const { startMinutes: DAY_START_MIN, endMinutes: DAY_END_MIN } =
    calendarRange(
      dayHours ?? { source: "weekly", closed: false, note: null, windows: [] },
      timed,
      showAllHours,
    );
  const DAY_HEIGHT = (DAY_END_MIN - DAY_START_MIN) * PX_PER_MINUTE;
  const HOUR_MARKS = Array.from(
    { length: (DAY_END_MIN - DAY_START_MIN) / 60 + 1 },
    (_, i) => DAY_START_MIN / 60 + i,
  );
  const topOf = (minutes: number) => (minutes - DAY_START_MIN) * PX_PER_MINUTE;
  const dayClosed = !!dayHours && dayHours.windows.length === 0;

  return (
    <div>
      <PageHeader
        eyebrow="תצוגה יומית"
        title="יומן החדרים"
        subtitle="לחיצה על הזמנה ביומן מאפשרת לבטל אותה"
      />
      <div className="grid xl:grid-cols-[1fr_290px] gap-6 items-start">
        {/* גובה הכרטיס לפי גובה המסך: בשתי עמודות בניכוי כותרת העמוד, בעמודה אחת כמעט מסך שלם.
            במסך נמוך נשמר גובה מינימלי והעמוד נגלל, בלי לכווץ תוכן */}
        <div className="card overflow-hidden order-2 xl:order-1 flex flex-col min-h-fit h-[calc(100dvh-6rem)] lg:h-[calc(100dvh-2rem)] xl:h-[calc(100dvh-15rem)]">
          <div className="px-5 py-4 border-b border-cream-200 flex flex-wrap items-center justify-between gap-2">
            <p className="text-lg font-semibold text-stone-900">
              {new Date(`${date}T00:00:00`).toLocaleDateString("he-IL", {
                weekday: "long",
                day: "numeric",
                month: "long",
                year: "numeric",
              })}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {outsideCount > 0 && (
                <span className="badge bg-amber-50 text-amber-800 ring-1 ring-amber-300">
                  {outsideCount} מחוץ לשעות הפעילות
                </span>
              )}
              <span className="badge bg-brand-50 text-brand-700">
                {confirmed.length} הזמנות
              </span>
            </div>
          </div>

          {dayHours && (
            <div className="px-5 py-3 border-b border-cream-200 bg-cream-50 flex flex-wrap items-center justify-between gap-3">
              {dayClosed ? (
                <p className="text-sm font-semibold text-red-700">
                  {dayHours.closed ? "יום סגור" : "אין פעילות ביום זה"}
                  {dayHours.note ? ` · ${dayHours.note}` : ""}. הזמנות קיימות
                  מוצגים בכל זאת.
                </p>
              ) : (
                <DayHours day={dayHours} />
              )}
              <label className="flex items-center gap-2 text-xs text-stone-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAllHours}
                  onChange={(e) => setShowAllHours(e.target.checked)}
                />
                הצג את כל שעות היממה
              </label>
            </div>
          )}

          <div className="relative flex-1 min-h-[18rem]">
            <div
              className="absolute inset-0 overflow-auto overflow-y-scroll scroll-pt-20 [scrollbar-color:var(--color-bronze-400)_var(--color-cream-200)] focus-visible:-outline-offset-3!"
              tabIndex={0}
              role="region"
              aria-label="טבלת השעות של היום, ניתנת לגלילה"
            >
              <div className="min-w-min">
                {/* שורת הכותרות נפרדת ודביקה: כל התאים בגובה הכותרת הארוכה ביותר */}
                <div className="sticky top-0 z-30 flex flex-nowrap! border-b border-cream-200 bg-white">
                  <div className="sticky right-0 w-16 shrink-0 border-l border-cream-100 bg-[color-mix(in_srgb,var(--color-bronze-50)_50%,white)] z-10" />
                  {ROOM_KEYS.map((roomKey) => (
                    <div
                      key={roomKey}
                      className="flex-1 basis-0! min-w-[8.75rem]! border-l border-cream-100 last:border-l-0 min-h-12 py-1 flex items-center justify-center gap-2 text-sm font-semibold text-stone-700"
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${ROOM_ACCENTS[roomKey].dot}`}
                      />
                      {ROOM_LABELS[roomKey]}
                    </div>
                  ))}
                </div>

                <div className="flex flex-nowrap!">
                  <div className="sticky right-0 w-16 shrink-0 border-l border-cream-100 bg-[color-mix(in_srgb,var(--color-bronze-50)_50%,white)] z-20">
                    <div className="relative my-3" style={{ height: DAY_HEIGHT }}>
                      {HOUR_MARKS.map((h) => (
                        <div
                          key={h}
                          className="absolute right-2 text-xs text-stone-400 tabular-nums -translate-y-1/2"
                          style={{ top: topOf(h * 60) }}
                        >
                          {String(h).padStart(2, "0")}:00
                        </div>
                      ))}
                    </div>
                  </div>

                  {ROOM_KEYS.map((roomKey) => (
                    <div
                      key={roomKey}
                      className="flex-1 basis-0! min-w-[8.75rem]! border-l border-cream-100 last:border-l-0"
                    >
                      <div
                        className={`relative my-3 ${dayHours ? CLOSED_BG : ""}`}
                        style={{ height: DAY_HEIGHT }}
                      >
                        {dayHours?.windows.map((w, i) => (
                          <div
                            key={i}
                            aria-hidden="true"
                            className={`absolute w-full border-y ${OPEN_BAND[w.activity]}`}
                            style={{
                              top: topOf(w.startMinutes),
                              height:
                                (w.endMinutes - w.startMinutes) * PX_PER_MINUTE,
                            }}
                          />
                        ))}
                        {HOUR_MARKS.map((h) => (
                          <div
                            key={h}
                            className="absolute w-full border-t border-black/5"
                            style={{ top: topOf(h * 60) }}
                          />
                        ))}

                        {timed
                          .filter((t) => t.a.room.key === roomKey)
                          .map(
                            ({
                              a,
                              start,
                              end,
                              startMinutes,
                              endMinutes,
                              outside,
                            }) => {
                              const top = topOf(startMinutes);
                              const height = Math.max(
                                (endMinutes - startMinutes) * PX_PER_MINUTE,
                                20,
                              );

                              return (
                                <button
                                  key={a.id}
                                  onClick={() => handleCancel(a.id)}
                                  disabled={cancellingId === a.id}
                                  title={
                                    outside
                                      ? "מחוץ לשעות הפעילות · לחץ לביטול ההזמנה"
                                      : "לחץ לביטול ההזמנה"
                                  }
                                  className={`absolute right-1.5 left-1.5 rounded-lg border text-right px-2 py-1 overflow-hidden shadow-sm transition-colors hover:bg-red-50 hover:border-red-300 hover:text-red-800 disabled:opacity-50 cursor-pointer ${ROOM_ACCENTS[roomKey].block} ${outside ? "border-dashed border-amber-500 ring-2 ring-amber-300" : ""}`}
                                  style={{ top, height }}
                                >
                                  <p className="text-xs font-semibold truncate">
                                    {a.user.name}
                                  </p>
                                  <p className="text-[11px] opacity-75 tabular-nums truncate">
                                    <span dir="ltr">
                                      {start.toLocaleTimeString("he-IL", {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })}
                                      {"–"}
                                      {end.toLocaleTimeString("he-IL", {
                                        hour: "2-digit",
                                        minute: "2-digit",
                                      })}
                                    </span>
                                  </p>
                                </button>
                              );
                            },
                          )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-4 order-1 xl:order-2">
          <div className="card p-4">
            <MonthCalendar
              value={date}
              onChange={setDate}
              markedDates={markedDates}
              markedLabel="יש הזמנות"
              onMonthChange={loadMonth}
            />
            <p className="text-xs text-stone-400 mt-3 text-center">
              נקודה מתחת לתאריך מציינת יום עם הזמנות
            </p>
          </div>
          <div className="card p-4">
            <p className="text-base font-semibold text-stone-900 mb-3">
              מקרא שעות
            </p>
            <ul className="space-y-2 text-sm text-stone-600">
              <li className="flex items-center gap-2">
                <ActivityBadge activity="GIRLS" /> שעות פתוחות למסלול בנות
              </li>
              <li className="flex items-center gap-2">
                <ActivityBadge activity="BOYS" /> שעות פתוחות למסלול בנים
              </li>
              <li className="flex items-center gap-2">
                <ActivityBadge activity="FAMILIES" /> שעות פתוחות לכל הלקוחות
              </li>
              <li className="flex items-center gap-2">
                <span
                  className={`w-5 h-5 rounded border border-stone-300 ${CLOSED_BG}`}
                />{" "}
                שעות סגורות
              </li>
              <li className="flex items-center gap-2">
                <span className="w-5 h-5 rounded border border-dashed border-amber-500 ring-2 ring-amber-300" />{" "}
                ההזמנה מחוץ לשעות הפעילות
              </li>
            </ul>
          </div>
          <div className="card p-4">
            <p className="text-base font-semibold text-stone-900 mb-3">
              חדרים
            </p>
            <ul className="grid grid-cols-3 items-start gap-x-2 gap-y-2">
              {ROOM_KEYS.map((key) => (
                <li
                  key={key}
                  className="flex items-center gap-2 text-sm text-stone-600 whitespace-nowrap"
                >
                  <span
                    className={`w-3 h-3 shrink-0 rounded ${ROOM_ACCENTS[key].dot}`}
                  />
                  {LEGEND_LABELS[key] ?? ROOM_LABELS[key]}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
