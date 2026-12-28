/** תוויות היומן. ללא תלות בשרת, כדי שגם הממשק ישתמש בהן */
export const OUTCOME_LABELS = {
  ACTIVE: "שיחה פעילה",
  SELF_SERVICE: "הסתיימה במענה האוטומטי",
  ANSWERED: "נענתה על ידי נציג",
  NO_ANSWER: "לא נענתה",
  BUSY: "תפוס",
  REJECTED: "נדחתה",
  ABANDONED: "נותקה בזמן ההמתנה",
  VOICEMAIL: "הושארה הודעה קולית",
  ERROR: "שגיאה",
  UNKNOWN: "תוצאה לא ידועה",
} as const;

export const HANDLING_LABELS = {
  NONE: "לא נדרש טיפול",
  PENDING: "ממתינה לטיפול",
  IN_PROGRESS: "בטיפול",
  DONE: "טופלה",
} as const;

export type Outcome = keyof typeof OUTCOME_LABELS;
export type Handling = keyof typeof HANDLING_LABELS;

/** תוצאות שבהן הלקוח ביקש נציג ולא קיבל מענה */
export const MISSED_OUTCOMES: Outcome[] = ["NO_ANSWER", "BUSY", "REJECTED", "ABANDONED"];

export const CALL_TABS = [
  { id: "all", label: "כל השיחות" },
  { id: "missed", label: "שיחות שלא נענו" },
  { id: "answered", label: "נענו על ידי נציג" },
  { id: "self", label: "מענה עצמי" },
  { id: "pending", label: "ממתינות לטיפול" },
] as const;
export type CallTab = (typeof CALL_TABS)[number]["id"];

export const EVENT_LABELS: Record<string, string> = {
  CALL_START: "תחילת שיחה",
  EXTENSION_ENTER: "כניסה לשלוחה",
  QUEUE_ENTER: "המתנה לנציג",
  AGENT_ATTEMPT: "ניסיון חיבור לנציג",
  AGENT_ANSWER: "נציג ענה",
  VOICEMAIL: "הודעה קולית",
  ERROR: "שגיאה",
  HANGUP: "ניתוק",
};

export const ATTEMPT_LABELS: Record<string, string> = {
  answered: "נענה",
  no_answer: "לא ענה",
  busy: "תפוס",
  rejected: "נדחה",
  canceled: "המתקשר ניתק",
};

export const callsChangedEvent = "calls:changed";

export function formatDuration(sec: number | null | undefined): string {
  if (sec == null) return "—";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = String(sec % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
