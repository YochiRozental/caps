const PROBE_ORIGIN = "http://internal.invalid";

/**
 * מאפשר רק נתיב פנימי באתר (מונע הפניה לאתר חיצוני דרך callbackUrl / next).
 * נדחים: כתובת מוחלטת, "//host", לוכסן הפוך (דפדפנים מתייחסים אליו כ-"/"), תווי בקרה (tab/שורה חדשה שהדפדפן מסיר), וכל ערך
 * שבפענוח מול מקור דמה יוצא מהמקור.
 */
export function safeInternalPath(value: string | null | undefined, fallback: string): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return fallback;
  if (/[\\\x00-\x1f\x7f]/.test(value)) return fallback;
  try {
    if (new URL(value, PROBE_ORIGIN).origin !== PROBE_ORIGIN) return fallback;
  } catch {
    return fallback;
  }
  return value;
}
