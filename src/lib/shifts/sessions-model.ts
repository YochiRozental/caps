import { addDays, occurrenceDatesBetween, parseIso, SHIFT_WEEKDAYS } from "@/lib/shifts/calendar";

/**
 * המודל העסקי המאושר למשמרות (הצעה למימוש; עדיין אינו מחובר ליצירת משמרות או למועדי התשלום — ראו הדוח):
 *  - התחייבות ל-12 מפגשים שבועיים זכאים, בשלוש קבוצות של 4 מפגשים. כל קבוצה = תשלום אחד במחיר קבוע, מראש.
 *  - הבסיס הוא מופעים זכאים ולא חודשים קלנדריים: חודש עם 5 מופעים של היום הקבוע עדיין מקנה 4 מפגשים לתשלום.
 *  - חג/יום שהמתחם סגור בו: המועד מדולג (נדחה), אינו נחשב כמפגש שנוצל, והמשמרת מתארכת בשבוע לכל מועד שנדחה.
 *  - היעדרות הלקוח = מפגש שנוצל (למעט חריג מנהל). ביטול מצד הקפסולה = מפגש חלופי (אינו מאריך ואינו גורע).
 * פונקציות טהורות בלבד (ללא מסד), כדי שאפשר יהיה לבדוק את כל המקרים לפני חיבור המודל לזרימה.
 */

export const SESSIONS_TOTAL = 12;
export const SESSIONS_PER_PAYMENT = 4;
export const PAYMENTS_COUNT = SESSIONS_TOTAL / SESSIONS_PER_PAYMENT;
/** תקרת שבועות לחיפוש מועדים (מגן מלולאה אינסופית אם כל המועדים סגורים) */
const MAX_WEEKS = 52;

export interface PlannedSession {
  /** 1..12 */
  number: number;
  date: string;
  /** 1..3: קבוצת התשלום */
  group: number;
}

export interface PostponedDate {
  date: string;
  reason: string;
}

export interface PaymentGroup {
  /** 1..3 */
  index: number;
  /** מועד התשלום: לפני המפגש הראשון בקבוצה (התשלום מראש). לקבוצה הראשונה — מועד אישור המשמרת */
  dueDate: string;
  sessionDates: string[];
  amountAgorot: number;
}

export interface TwelveSessionPlan {
  sessions: PlannedSession[];
  postponed: PostponedDate[];
  groups: PaymentGroup[];
  startDate: string;
  /** תאריך המפגש ה-12 (כולל הארכות בגלל חגים) */
  endDate: string;
  totalAgorot: number;
}

/**
 * תכנון 12 מפגשים זכאים מתאריך ההתחלה, ביום השבוע הקבוע. closedReason(date) מחזיר סיבה אם המתחם סגור באותו תאריך
 * (חג/סגירה מפורשת), אחרת null. מחיר לקבוצה קבוע; סך הכול = 3 × מחיר הקבוצה, ללא קשר למספר המופעים בחודש.
 */
export function planTwelveSessions(input: {
  startDate: string;
  weekday: number;
  groupPriceAgorot: number;
  closedReason: (dateIso: string) => string | null;
  /** מועד אישור המשמרת (YYYY-MM-DD): מועד התשלום הראשון. ברירת מחדל: תאריך ההתחלה */
  confirmedOn?: string;
}): TwelveSessionPlan {
  const { startDate, weekday, groupPriceAgorot, closedReason } = input;
  if (!parseIso(startDate)) throw new RangeError("תאריך התחלה לא תקין");
  if (!SHIFT_WEEKDAYS.includes(weekday as (typeof SHIFT_WEEKDAYS)[number])) throw new RangeError("יום שבוע לא תקין למשמרת");
  if (!Number.isInteger(groupPriceAgorot) || groupPriceAgorot < 0) throw new RangeError("מחיר לא תקין");

  const candidates = occurrenceDatesBetween(startDate, addDays(startDate, MAX_WEEKS * 7), weekday);
  const sessions: PlannedSession[] = [];
  const postponed: PostponedDate[] = [];
  for (const date of candidates) {
    if (sessions.length === SESSIONS_TOTAL) break;
    const reason = closedReason(date);
    if (reason) {
      postponed.push({ date, reason });
      continue;
    }
    sessions.push({ number: sessions.length + 1, date, group: Math.floor(sessions.length / SESSIONS_PER_PAYMENT) + 1 });
  }
  if (sessions.length < SESSIONS_TOTAL) throw new RangeError("לא נמצאו 12 מועדים פתוחים בטווח סביר");

  const groups: PaymentGroup[] = Array.from({ length: PAYMENTS_COUNT }, (_, i) => {
    const dates = sessions.filter((s) => s.group === i + 1).map((s) => s.date);
    return { index: i + 1, dueDate: i === 0 ? (input.confirmedOn ?? startDate) : dates[0], sessionDates: dates, amountAgorot: groupPriceAgorot };
  });
  return { sessions, postponed, groups, startDate, endDate: sessions[sessions.length - 1].date, totalAgorot: groupPriceAgorot * PAYMENTS_COUNT };
}

/** מצבי מפגש במודל: מתוכנן, נוצל (התקיים או היעדרות לקוח), נדחה (חג), חלופי (במקום מפגש שבוטל ע"י הקפסולה) */
export type SessionState = "SCHEDULED" | "ATTENDED" | "ABSENT" | "ABSENT_EXCUSED" | "POSTPONED" | "CANCELLED_BY_CAPSULE" | "REPLACEMENT";

/**
 * ספירת מפגשים לתצוגה (מנהל ולקוח): נוצל = התקיים + היעדרות לקוח (שלא אושרה כחריג) + מפגש חלופי שהתקיים.
 * מפגש שנדחה בגלל חג, או שבוטל ע"י הקפסולה ותואם לו חלופי, אינו נספר כנוצל. נותרו = 12 − נוצלו (לא שלילי).
 */
export function sessionCounters(states: { state: SessionState; past: boolean }[]): { used: number; remaining: number; replacementsOwed: number } {
  const used = states.filter((s) => s.past && (s.state === "ATTENDED" || s.state === "ABSENT" || s.state === "REPLACEMENT")).length;
  const cancelledByCapsule = states.filter((s) => s.state === "CANCELLED_BY_CAPSULE").length;
  const replacements = states.filter((s) => s.state === "REPLACEMENT").length;
  return { used, remaining: Math.max(0, SESSIONS_TOTAL - used), replacementsOwed: Math.max(0, cancelledByCapsule - replacements) };
}
