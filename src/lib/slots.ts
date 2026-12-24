import { MAX_DURATION_MINUTES, SLOT_STEP_MINUTES } from "@/lib/business-rules";
import { formatMinutes } from "@/lib/opening-hours";

/** כל שעות ההתחלה האפשריות ביממה (HH:mm), בקפיצות של SLOT_STEP_MINUTES. הסינון לפי שעות הפעילות נעשה מול הלוח המרכזי (opening-hours) */
export function buildTimeOptions(): string[] {
  const options: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += SLOT_STEP_MINUTES) {
    options.push(formatMinutes(minutes));
  }
  return options;
}

export function todayIsoDate(): string {
  const d = new Date();
  const offset = d.getTimezoneOffset();
  const local = new Date(d.getTime() - offset * 60000);
  return local.toISOString().slice(0, 10);
}

export function combineDateAndTime(dateStr: string, timeStr: string): Date {
  return new Date(`${dateStr}T${timeStr}:00`);
}

/** ברירת המחדל למשך הזמנה באתר: שעה */
export const DEFAULT_WEB_DURATION_MINUTES = 60;

/** משכי ההזמנה שלקוח יכול לבחור באתר: שעה עד 4 שעות רצופות, בשעות שלמות בלבד */
export const WEB_DURATION_OPTIONS = [
  { label: "שעה", minutes: 60 },
  { label: "שעתיים", minutes: 120 },
  { label: "3 שעות", minutes: 180 },
  { label: "4 שעות", minutes: 240 },
];

export const isWebDuration = (minutes: number) => WEB_DURATION_OPTIONS.some((o) => o.minutes === minutes);

/** משכי ההזמנה בטופס הידני של המנהל: כל רבע שעה, עד המשך המרבי */
export const ADMIN_DURATION_OPTIONS = Array.from({ length: MAX_DURATION_MINUTES / SLOT_STEP_MINUTES }, (_, i) => {
  const minutes = (i + 1) * SLOT_STEP_MINUTES;
  return { label: adminDurationLabel(minutes), minutes };
});

function adminDurationLabel(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m} דקות`;
  const hours = h === 1 ? "שעה" : h === 2 ? "שעתיים" : `${h} שעות`;
  return m === 0 ? hours : `${hours} ו-${m} דקות`;
}

/** תפריט המשך של קו הטלפון הישן: הסדר קובע את ההקשות ואת ההקלטה, ולכן אין לשנות אותו */
export const DURATION_OPTIONS = [
  { label: "15 דקות", minutes: 15 },
  { label: "30 דקות", minutes: 30 },
  { label: "45 דקות", minutes: 45 },
  { label: "שעה", minutes: 60 },
  { label: "שעה וחצי", minutes: 90 },
  { label: "שעתיים", minutes: 120 },
  { label: "3 שעות", minutes: 180 },
];
