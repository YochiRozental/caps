/**
 * שעות משמרות (ומחיר): טיפוסים, תצוגה, תמחור ואימות. פונקציות טהורות, בטוחות לדפדפן ולשרת.
 * הנתונים עצמם נשמרים בטבלת ShiftWindow ונערכים ע"י מנהל (ראו windows-db.ts).
 *
 * תמחור: מחיר קבוע לשעות המשמרת ל-4 מפגשים, בשקלים שלמים; משמרת של 12 מפגשים היא פי שלושה ומשולמת בעסקה אחת.
 * (שמות השדות monthly* נשמרו מהמודל הקודם.)
 */

export interface ShiftWindowDef {
  id: string;
  name: string;
  startMinutes: number;
  endMinutes: number;
  monthlyPriceAgorot: number;
  /** מחיר חודשי למשמרת בחדר סדנאות (ברירת מחדל כפול מהרגיל, נערך ע"י מנהל) */
  workshopMonthlyPriceAgorot: number;
  active: boolean;
  sortOrder: number;
}

/** המחיר החודשי של המשמרת לפי החדר: חדר סדנאות במחיר נפרד */
/** מחיר משמרת לפי חדר: חדר סדנאות במחיר נפרד; קפסולה 1+2 (שני חדרים) במחיר כפול מחדר רגיל */
export function windowPriceFor(w: Pick<ShiftWindowDef, "monthlyPriceAgorot" | "workshopMonthlyPriceAgorot">, roomKey: string): number {
  if (roomKey === "WORKSHOP") return w.workshopMonthlyPriceAgorot;
  return roomKey === "ROOM1_2" ? w.monthlyPriceAgorot * 2 : w.monthlyPriceAgorot;
}

/** מספר המפגשים שלפיו מחושב המחיר לשעה של משמרת (מחיר המשמרת משולם לכל 4 מפגשים) */
const SHIFT_SESSIONS_PER_PAYMENT = 4;

/** מחיר לשעה להצגה במחירון (באתר ובקו הטלפון), באגורות ומעוגל לאגורה. תצוגה בלבד: החיוב הוא לפי המחיר של שעות המשמרת */
export function shiftHourlyAgorot(priceAgorot: number, w: Pick<ShiftWindowDef, "startMinutes" | "endMinutes">): number {
  const hours = (w.endMinutes - w.startMinutes) / 60;
  return Math.round(priceAgorot / SHIFT_SESSIONS_PER_PAYMENT / hours);
}

export const SHIFT_WINDOW_STEP_MINUTES = 15;
export const MAX_WINDOW_NAME_LENGTH = 40;
export const MAX_MONTHLY_PRICE_SHEKEL = 100_000;
export const MAX_SHIFT_WINDOWS = 12;

export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

export function windowLabelOf(w: Pick<ShiftWindowDef, "name" | "startMinutes" | "endMinutes">): string {
  // תווי בידוד LTR (LRI…PDI): המקבילה ל-dir="ltr" בטקסט רגיל, כי המחרוזת מוצגת גם בתוך <option>
  return `${w.name} \u2066${hhmm(w.startMinutes)}–${hhmm(w.endMinutes)}\u2069`;
}

export interface WindowInput {
  id?: string;
  name: string;
  startMinutes: number;
  endMinutes: number;
  /** בשקלים שלמים */
  monthlyPriceShekel: number;
  /** בשקלים שלמים: מחיר חדר סדנאות. חסר = משמרת חדשה מקבלת כפול מהמחיר הרגיל, ומשמרת קיימת שומרת את מחירה */
  workshopMonthlyPriceShekel?: number;
  active: boolean;
}

/** אימות רשימת משמרות לשמירה. מחזיר הודעת שגיאה או null */
export function validateWindowInputs(list: WindowInput[]): string | null {
  if (list.length === 0 || list.length > MAX_SHIFT_WINDOWS) return `מספר המשמרות בטבלה חייב להיות בין 1 ל-${MAX_SHIFT_WINDOWS}`;
  for (const w of list) {
    const name = w.name.trim();
    if (!name || name.length > MAX_WINDOW_NAME_LENGTH) return `שם משמרת חייב להיות באורך 1 עד ${MAX_WINDOW_NAME_LENGTH} תווים`;
    for (const v of [w.startMinutes, w.endMinutes]) {
      if (!Number.isInteger(v) || v < 0 || v > 24 * 60 || v % SHIFT_WINDOW_STEP_MINUTES !== 0) return `שעה חייבת להיות בקפיצות של ${SHIFT_WINDOW_STEP_MINUTES} דקות`;
    }
    if (w.startMinutes >= w.endMinutes) return `במשמרת "${name}" שעת הסיום חייבת להיות אחרי שעת ההתחלה`;
    if (!Number.isInteger(w.monthlyPriceShekel) || w.monthlyPriceShekel <= 0 || w.monthlyPriceShekel > MAX_MONTHLY_PRICE_SHEKEL) {
      return `מחיר ל-4 מפגשים של "${name}" חייב להיות מספר שלם של שקלים בין 1 ל-${MAX_MONTHLY_PRICE_SHEKEL}`;
    }
    if (w.workshopMonthlyPriceShekel !== undefined && (!Number.isInteger(w.workshopMonthlyPriceShekel) || w.workshopMonthlyPriceShekel <= 0 || w.workshopMonthlyPriceShekel > MAX_MONTHLY_PRICE_SHEKEL)) {
      return `מחיר ל-4 מפגשים של "${name}" בחדר סדנאות חייב להיות מספר שלם של שקלים בין 1 ל-${MAX_MONTHLY_PRICE_SHEKEL}`;
    }
  }
  const active = list.filter((w) => w.active).sort((a, b) => a.startMinutes - b.startMinutes);
  if (active.length === 0) return "חייבת להישאר לפחות משמרת פעילה אחת";
  for (let i = 1; i < active.length; i++) {
    if (active[i].startMinutes < active[i - 1].endMinutes) return `המשמרות "${active[i - 1].name.trim()}" ו-"${active[i].name.trim()}" חופפות בשעות`;
  }
  return null;
}

// ───────────── רישום משמרות בצד הלקוח (תוויות בלבד) ─────────────

let registry: ShiftWindowDef[] = [];

/** נקרא ע"י ShiftWindowsProvider לפני הצגת רכיבים שמציגים שם משמרת לפי מזהה. תצוגה בלבד: אין בכך שום חישוב עסקי */
export function setShiftWindowRegistry(windows: ShiftWindowDef[]) {
  registry = windows;
}

export function windowLabelById(id: string): string {
  const w = registry.find((x) => x.id === id);
  return w ? windowLabelOf(w) : id;
}
