/**
 * העדפות נגישות של המשתמש — לוגיקה טהורה (ללא DOM) כדי שאפשר יהיה לבדוק אותה.
 *
 * העיקרון: ברירת המחדל לא משנה כלום באתר. כל התאמה חזותית מוחלת רק כ-data attribute על <html>,
 * ו-CSS מותנה (src/app/a11y.css) קורא אותו. כך שינוי עיצוב עתידי נוגע בטוקנים בלבד, לא במנגנון.
 *
 * הערכים שנשמרים ב-localStorage הם "בחירה מפורשת" בלבד. כשאין בחירה, ניגודיות ותנועה
 * נגזרות מהעדפות מערכת ההפעלה/הדפדפן (prefers-contrast / prefers-reduced-motion).
 */

export const A11Y_STORAGE_KEY = "caps-a11y-v1";

export const TEXT_SCALES = [100, 110, 125, 150, 175, 200] as const;
export type TextScale = (typeof TEXT_SCALES)[number];

export type StoredPrefs = {
  text?: TextScale;
  contrast?: boolean;
  links?: boolean;
  focus?: boolean;
  motion?: boolean;
};

export type OsPrefs = { reducedMotion: boolean; moreContrast: boolean };

export type A11yState = {
  text: TextScale;
  contrast: boolean;
  links: boolean;
  focus: boolean;
  motion: boolean;
};

export const A11Y_ATTRS = {
  text: "data-a11y-text",
  contrast: "data-a11y-contrast",
  links: "data-a11y-links",
  focus: "data-a11y-focus",
  motion: "data-a11y-motion",
} as const;

function isScale(v: unknown): v is TextScale {
  return typeof v === "number" && (TEXT_SCALES as readonly number[]).includes(v);
}

/** קריאה בטוחה: כל קלט פגום (לא JSON, לא אובייקט, ערכים לא מוכרים) מניב "אין בחירה". */
export function parseStored(raw: string | null | undefined): StoredPrefs {
  if (!raw) return {};
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return {};
  const d = data as Record<string, unknown>;
  const out: StoredPrefs = {};
  if (isScale(d.text)) out.text = d.text;
  if (typeof d.contrast === "boolean") out.contrast = d.contrast;
  if (typeof d.links === "boolean") out.links = d.links;
  if (typeof d.focus === "boolean") out.focus = d.focus;
  if (typeof d.motion === "boolean") out.motion = d.motion;
  return out;
}

/** בחירה מפורשת גוברת; בלעדיה ניגודיות ותנועה נגזרות מהמערכת. */
export function resolveState(stored: StoredPrefs, os: OsPrefs): A11yState {
  return {
    text: stored.text ?? 100,
    contrast: stored.contrast ?? os.moreContrast,
    links: stored.links ?? false,
    focus: stored.focus ?? false,
    motion: stored.motion ?? os.reducedMotion,
  };
}

/** null = להסיר את ה-attribute (מצב ברירת מחדל). */
export function stateToAttributes(s: A11yState): Record<(typeof A11Y_ATTRS)[keyof typeof A11Y_ATTRS], string | null> {
  return {
    [A11Y_ATTRS.text]: s.text === 100 ? null : String(s.text),
    [A11Y_ATTRS.contrast]: s.contrast ? "high" : null,
    [A11Y_ATTRS.links]: s.links ? "on" : null,
    [A11Y_ATTRS.focus]: s.focus ? "strong" : null,
    [A11Y_ATTRS.motion]: s.motion ? "reduce" : null,
  };
}

export function stepScale(current: TextScale, dir: 1 | -1): TextScale {
  const i = TEXT_SCALES.indexOf(current);
  return TEXT_SCALES[Math.min(TEXT_SCALES.length - 1, Math.max(0, i + dir))];
}
