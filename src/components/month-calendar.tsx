"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "@/components/ui";

const WEEKDAY_LABELS = ["א", "ב", "ג", "ד", "ה", "ו", "ש"];
const MONTH_LABELS = [
  "ינואר",
  "פברואר",
  "מרץ",
  "אפריל",
  "מאי",
  "יוני",
  "יולי",
  "אוגוסט",
  "ספטמבר",
  "אוקטובר",
  "נובמבר",
  "דצמבר",
];

function toIsoDate(year: number, month: number, day: number) {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseIsoDate(iso: string) {
  const [y, m, d] = iso.split("-").map(Number);
  return { year: y, month: m - 1, day: d };
}

type MonthCalendarProps = {
  value: string;
  onChange: (date: string) => void;
  minDate?: string;
  markedDates?: Set<string>;
  onMonthChange?: (year: number, month: number) => void;
  /** טקסט לקוראי מסך עבור ימים מסומנים (הנקודה הוויזואלית) */
  markedLabel?: string;
};

const WEEKDAY_FULL = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];

/** שם נגיש מלא ליום: "יום ראשון, 5 בינואר 2026" (המספר הנראה נכלל בשם) */
function dayName(year: number, month: number, day: number) {
  const wd = new Date(year, month, day).getDay();
  return `יום ${WEEKDAY_FULL[wd]}, ${day} ב${MONTH_LABELS[month]} ${year}`;
}

export function MonthCalendar({ value, onChange, minDate, markedDates, onMonthChange, markedLabel = "מסומן" }: MonthCalendarProps) {
  const headingId = useId();
  const gridRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);
  const selected = parseIsoDate(value);
  const [viewYear, setViewYear] = useState(selected.year);
  const [viewMonth, setViewMonth] = useState(selected.month);

  // keep the displayed month in sync when `value` changes from outside (e.g. a restored selection)
  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- syncs the visible month to an externally changed `value` (props -> state) */
    setViewYear(selected.year);
    setViewMonth(selected.month);
    /* eslint-enable react-hooks/set-state-in-effect */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  const todayIso = toIsoDate(
    new Date().getFullYear(),
    new Date().getMonth(),
    new Date().getDate()
  );

  function changeMonth(delta: number) {
    let year = viewYear;
    let month = viewMonth + delta;
    if (month < 0) {
      month = 11;
      year -= 1;
    } else if (month > 11) {
      month = 0;
      year += 1;
    }
    setViewYear(year);
    setViewMonth(month);
    onMonthChange?.(year, month);
  }

  const firstOfMonth = new Date(viewYear, viewMonth, 1);
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const leadingBlanks = firstOfMonth.getDay();

  const cells: (number | null)[] = [
    ...Array.from({ length: leadingBlanks }, () => null),
    ...Array.from({ length: daysInMonth }, (_, i) => i + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const isEnabled = (day: number) => !(minDate && toIsoDate(viewYear, viewMonth, day) < minDate);
  // roving tabindex: עצירת Tab אחת ללוח — היום הנבחר, אחרת היום, אחרת היום הפנוי הראשון
  const inView = (iso: string) => iso.startsWith(`${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-`);
  const tabIso = inView(value) && isEnabled(selected.day)
    ? value
    : inView(todayIso) && isEnabled(parseIsoDate(todayIso).day)
      ? todayIso
      : toIsoDate(viewYear, viewMonth, Array.from({ length: daysInMonth }, (_, i) => i + 1).find(isEnabled) ?? 1);

  // אחרי מעבר חודש בעקבות חץ — מעבירים Focus ליום היעד
  useEffect(() => {
    if (!pendingFocus.current) return;
    gridRef.current?.querySelector<HTMLButtonElement>(`[data-iso="${pendingFocus.current}"]`)?.focus();
    pendingFocus.current = null;
  }, [viewYear, viewMonth]);

  function onGridKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const iso = (e.target as HTMLElement).getAttribute("data-iso");
    if (!iso) return;
    // RTL: החץ השמאלי מתקדם ליום הבא (כך הוא מוצג בלוח)
    const delta: Record<string, number> = { ArrowLeft: 1, ArrowRight: -1, ArrowDown: 7, ArrowUp: -7 };
    const d = delta[e.key];
    if (d === undefined) return;
    e.preventDefault();
    const { year, month, day } = parseIsoDate(iso);
    const t = new Date(year, month, day + d);
    const target = toIsoDate(t.getFullYear(), t.getMonth(), t.getDate());
    if (minDate && target < minDate) return;
    if (t.getFullYear() === viewYear && t.getMonth() === viewMonth) {
      gridRef.current?.querySelector<HTMLButtonElement>(`[data-iso="${target}"]`)?.focus();
    } else {
      pendingFocus.current = target;
      setViewYear(t.getFullYear());
      setViewMonth(t.getMonth());
      onMonthChange?.(t.getFullYear(), t.getMonth());
    }
  }

  return (
    <div className="select-none" role="group" aria-labelledby={headingId}>
      <div className="flex items-center justify-between mb-3">
        <button
          type="button"
          onClick={() => changeMonth(-1)}
          className="w-9 h-9 rounded-full bg-white ring-1 ring-cream-300 shadow-sm text-stone-500 hover:ring-bronze-300 hover:text-brand-700 flex items-center justify-center transition-colors"
          aria-label="חודש קודם"
        >
          <Icon name="chevronRight" className="w-4 h-4" />
        </button>
        <p id={headingId} aria-live="polite" className="font-semibold text-stone-900 text-base">
          {MONTH_LABELS[viewMonth]} {viewYear}
        </p>
        <button
          type="button"
          onClick={() => changeMonth(1)}
          className="w-9 h-9 rounded-full bg-white ring-1 ring-cream-300 shadow-sm text-stone-500 hover:ring-bronze-300 hover:text-brand-700 flex items-center justify-center transition-colors"
          aria-label="חודש הבא"
        >
          <Icon name="chevronLeft" className="w-4 h-4" />
        </button>
      </div>

      <div aria-hidden="true" className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-bronze-500 mb-2 pb-2 border-b border-cream-200">
        {WEEKDAY_LABELS.map((d) => (
          <div key={d}>{d}</div>
        ))}
      </div>

      <div ref={gridRef} onKeyDown={onGridKeyDown} className="grid grid-cols-7 gap-1">
        {cells.map((day, i) => {
          if (day === null) return <div key={i} />;
          const iso = toIsoDate(viewYear, viewMonth, day);
          const isSelected = iso === value;
          const isToday = iso === todayIso;
          const isDisabled = !!minDate && iso < minDate;
          const isMarked = markedDates?.has(iso);

          return (
            <button
              type="button"
              key={i}
              disabled={isDisabled}
              data-iso={iso}
              tabIndex={iso === tabIso ? 0 : -1}
              aria-pressed={isSelected}
              aria-current={isToday ? "date" : undefined}
              aria-label={`${dayName(viewYear, viewMonth, day)}${isMarked ? `, ${markedLabel}` : ""}`}
              onClick={() => onChange(iso)}
              className={`relative mx-auto w-9 h-9 sm:w-10 sm:h-10 rounded-full text-sm tabular-nums transition-all duration-150 ${
                isSelected
                  ? "bg-linear-to-b from-brand-500 to-brand-700 text-white font-semibold shadow-brand ring-4 ring-brand-600/10"
                  : isDisabled
                    ? "text-stone-300 cursor-not-allowed"
                    : isToday
                      ? "ring-1 ring-bronze-300 text-bronze-700 font-semibold hover:bg-bronze-50"
                      : "text-stone-700 hover:bg-white hover:shadow-sm hover:ring-1 hover:ring-cream-300"
              }`}
            >
              {day}
              {isMarked && !isSelected && (
                <span className="absolute bottom-1 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-gold-500" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
