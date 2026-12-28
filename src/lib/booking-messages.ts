/**
 * קטלוג מרכזי להודעות מניעת הזמנות ורכישות (קליניקות, כרטיסיות, משמרות).
 *
 * מקום אחד לראות, לנהל ולשנות את כל ההודעות. כל סיבת חסימה היא קוד יציב וייחודי; אין בקוד ההזמנות והרכישות
 * ניסוח עברי חופשי להודעות חסימה (נאכף בבדיקה booking-messages.test.ts).
 *
 * כללים:
 *  - ניסוח אחד משותף (text) הוא ברירת המחדל. ניסוח נפרד לטלפון (ivr) קיים רק כשיש הבדל אמיתי (הקראה, בלי הפניה למסך).
 *  - ערכים כמו מכסת החזקות, זמן פקיעה ומכסת משמרות מגיעים כפרמטרים מההגדרות הקיימות, לא כמספרים בהודעה.
 *  - אין כאן מידע פנימי או טכני (מסלול, מגדר, שם ספק, מזהים), ואין הבטחה לפעולה שאינה קיימת במערכת.
 *  - הקובץ טהור (בלי ייבוא שרת), ולכן משמש גם את הלקוח וגם את השרת.
 *  - הקוד יציב ונשלח ב-API בשדה code (או reason כשה-code הקיים שייך לסוג השגיאה); שינוי ניסוח אינו משנה קוד.
 */

export type MessageCategory =
  | "account"
  | "availability"
  | "rooms"
  | "packages"
  | "payments"
  | "sessions"
  | "general";

export type MessageParams = Record<string, string | number | boolean | undefined>;
type Text = string | ((p: MessageParams) => string);
interface Def {
  category: MessageCategory;
  /** ניסוח משותף (ברירת מחדל) */
  text: Text;
  /** ניסוח נפרד להקראה בטלפון, רק כשיש בו צורך */
  ivr?: Text;
}

const def = (category: MessageCategory, text: Text, ivr?: Text): Def => ({ category, text, ivr });

const num = (v: MessageParams[string]) => (typeof v === "number" ? v : undefined);

export const BOOKING_MESSAGES = {
  // ───────────── חשבון והרשאות ─────────────
  AUTH_REQUIRED: def("account", "יש להתחבר כדי להמשיך."),
  SIGNED_OUT: def("account", "אתה לא מחובר, ולכן אינך יכול להזמין קליניקה."),
  EMAIL_NOT_VERIFIED: def("account", "כדי להמשיך, יש לאמת את כתובת המייל."),
  PROFILE_INCOMPLETE: def("account", "יש להשלים את פרטי החשבון לפני ההזמנה."),
  ACCOUNT_SETUP_PENDING: def("account", "טרם הושלמה הגדרת החשבון. להשלמת התהליך יש לפנות להנהלת הקפסולה."),
  NOT_APPROVED: def("account", "הפעולה אפשרית רק לחשבון מאושר. מצב החשבון מופיע במסך מצב החשבון."),
  AWAITING_APPROVAL: def("account", "החשבון שלך ממתין לאישור מנהל, ולכן עדיין אי אפשר להזמין קפסולות."),
  AWAITING_APPROVAL_DETAILS: def("account", "החשבון שלך ממתין לאישור מנהל, ולכן עדיין אי אפשר להזמין קפסולות. כדי שנוכל לאשר אותו, יש להשלים את פרטי החשבון."),
  ACCOUNT_BLOCKED: def("account", "החשבון אינו פעיל להזמנות. לפרטים יש לפנות להנהלה."),
  ADULT_DECLARATION_REQUIRED: def("account", "לפני רכישה יש לאשר שאתם בני 18 ומעלה."),
  PASSWORD_CHANGE_REQUIRED: def("account", "יש להחליף את הסיסמה הזמנית לפני המשך."),
  CLIENT_ONLY: def("account", "הפעולה זמינה ללקוחות בלבד."),
  ADMIN_ONLY: def("account", "הפעולה זמינה למנהל בלבד."),
  FORBIDDEN: def("account", "אין הרשאה לבצע פעולה זו."),
  CUSTOMER_NOT_FOUND: def("account", "הלקוח לא נמצא."),
  CUSTOMER_NOT_APPROVED: def("account", "לא ניתן לאשר הזמנה ללקוח שאינו מאושר או שנחסם."),

  // ───────────── זמינות ושעות פעילות ─────────────
  INVALID_DATETIME: def("availability", "התאריך או השעה אינם תקינים. יש לבחור מחדש."),
  END_BEFORE_START: def("availability", "שעת הסיום חייבת להיות אחרי שעת ההתחלה."),
  START_NOT_ON_HOUR: def("availability", "שעת ההתחלה חייבת להיות שעה עגולה."),
  DURATION_TOO_SHORT: def("availability", (p) => `משך ההזמנה המינימלי הוא ${num(p.min) ?? ""} דקות.`),
  DURATION_TOO_LONG: def("availability", (p) => `משך ההזמנה המקסימלי הוא ${num(p.max) ?? ""} דקות.`),
  DURATION_WHOLE_HOURS: def("availability", "ניתן להזמין קליניקה לשעה, שעתיים, 3 או 4 שעות שלמות."),
  DURATION_UNAVAILABLE: def("availability", "אין קליניקה פנויה לכל משך ההזמנה. יש לבחור משך קצר יותר או מועד אחר."),
  DURATION_STEP: def("availability", (p) => `משך ההזמנה חייב להיות מכפלה של ${num(p.step) ?? ""} דקות.`),
  PAST_TIME: def("availability", "השעה שנבחרה כבר עברה. יש לבחור שעה מאוחרת יותר."),
  SHABBAT_CLOSED: def("availability", "הקפסולה סגורה בשבת. יש לבחור יום אחר."),
  CHAG_CLOSED: def("availability", "הקפסולה סגורה ביום טוב. יש לבחור יום אחר."),
  EREV_EARLY_END: def("availability", "בערב שבת ובערב חג אפשר להזמין רק עד השעה 12:00. יש לבחור שעה מוקדמת יותר."),
  MOTZAEI_NOT_YET: def("availability", (p) => `במוצאי שבת וחג אפשר להזמין החל מהשעה ${p.from ?? ""}. יש לבחור שעה מאוחרת יותר.`),
  CLOSURE_UNKNOWN: def("availability", "לא ניתן לבצע הזמנה כרגע. יש לנסות שוב מאוחר יותר."),
  DAY_CLOSED: def(
    "availability",
    (p) => `הקפסולה סגורה בתאריך זה${p.note ? ` (${p.note})` : ""}. יש לבחור תאריך אחר.`,
    (p) => `הקפסולה סגורה בתאריך זה${p.note ? `, ${p.note}` : ""}. יש לבחור תאריך אחר.`,
  ),
  HOURS_LOADING: def("availability", "שעות הפעילות נטענות..."),
  NO_ACTIVITY_DAY: def("availability", "לא ניתן לבצע הזמנה בתאריך זה. יש לבחור תאריך אחר."),
  OUTSIDE_HOURS: def(
    "availability",
    "השעה שנבחרה אינה זמינה להזמנה. יש לבחור שעה אחרת מהשעות הפנויות.",
    "השעה שנבחרה אינה זמינה. יש לבחור שעה אחרת.",
  ),
  SELECT_VALID_START: def("availability", "יש לבחור שעת התחלה תקינה."),
  SELECT_VALID_DATE: def("availability", "יש להזין תאריך תקין, מהיום ואילך."),
  MISSING_DETAILS: def("availability", "חסרים פרטים להשלמת ההזמנה."),

  // ───────────── חדרים ותפוסה ─────────────
  ROOM_UNAVAILABLE: def("rooms", "הקליניקה שנבחרה אינה זמינה כרגע. יש לבחור קליניקה אחרת."),
  ROOM_INVALID: def("rooms", "הקליניקה שנבחרה אינה קיימת. יש לבחור מחדש."),
  ROOM_TAKEN: def(
    "rooms",
    "הקליניקה כבר תפוסה בשעה זו. יש לבחור שעה אחרת או קליניקה אחרת.",
    "הקליניקה תפוסה בשעה זו. יש לבחור שעה אחרת.",
  ),
  NO_CLINIC_AVAILABLE: def("rooms", "אין קליניקה פנויה במועד שנבחר. יש לבחור מועד אחר."),
  AUTO_PICK_STALE: def("rooms", "המועד השתנה. יש לבצע בחירת קליניקה מחדש."),
  HOLD_LIMIT: def(
    "rooms",
    (p) => {
      const max = num(p.max);
      const minutes = num(p.minutes);
      return `הגעת למכסת ההזמנות הממתינות לתשלום${max !== undefined ? ` (${max})` : ""}. יש להשלים תשלום באחת מהן או להמתין לפקיעת תוקפן${minutes !== undefined ? ` (עד ${minutes} דקות)` : ""}.`;
    },
    (p) => {
      const max = num(p.max);
      const minutes = num(p.minutes);
      return `הגעת למכסת ההזמנות הממתינות לתשלום${max !== undefined ? `, שהיא ${max}` : ""}. יש להשלים תשלום באחת מהן או להמתין לפקיעת תוקפן${minutes !== undefined ? `, עד ${minutes} דקות` : ""}.`;
    },
  ),
  HOLD_RESERVED: def("rooms", "הקפסולה שמורה עבורך"),
  HOLD_PAYMENT_OPEN: def(
    "rooms",
    "יש לך קפסולה שמורה עם תשלום פתוח. יש להשלים את התשלום, או לבטל את השמירה, ורק אז להזמין מועד או משך אחר.",
  ),

  // ───────────── כרטיסיות ויתרות ─────────────
  INSUFFICIENT_BALANCE: def("packages", (p) => {
    const base = p.workshop ? "אין מספיק שעות בכרטיסיית הסדנאות להזמנה זו." : "אין מספיק שעות בכרטיסייה להזמנה זו.";
    return p.canPayCash ? `${base} אפשר לשלם בכסף.` : base;
  }),
  BALANCE_CHANGED: def("packages", "היתרה השתנתה. יש לבדוק את היתרה ולנסות שוב."),
  BALANCE_COVERS_ORDER: def("packages", "היתרה מכסה את ההזמנה במלואה. יש לאשר את ההזמנה מהיתרה, ללא תשלום."),
  PACKAGE_UNKNOWN: def("packages", "הכרטיסייה שנבחרה אינה קיימת. יש לבחור מחדש."),
  PACKAGE_NOT_AVAILABLE_ONLINE: def("packages", "כרטיסיית חדר סדנאות אינה זמינה לרכישה עצמאית."),
  PACKAGE_PURCHASE_OPEN: def("packages", "יש רכישת כרטיסייה פתוחה. יש להמשיך אותה או לבדוק את מצבה לפני רכישה חדשה."),
  CASH_BOOKING_NOT_AVAILABLE: def(
    "packages",
    "בשלב זה אפשר להזמין קליניקה רק מיתרת כרטיסייה. תשלום בכסף זמין לרכישת כרטיסייה בלבד.",
  ),

  // ───────────── תשלומים והחזקות ─────────────
  PAYMENT_UNAVAILABLE: def("payments", (p) => `לא ניתן להשלים תשלום כרגע, ולכן ${p.context === "package" ? "הכרטיסייה לא נרכשה" : p.context === "session" ? "המשמרת לא נרכשה" : "ההזמנה לא נקבעה"}. יש לנסות שוב מאוחר יותר.`),
  PAYMENT_REQUIRED: def("payments", "ההזמנה מושלמת במסך התשלום. יש להתחיל מחדש מעמוד ההזמנה."),
  HOLD_EXPIRED: def("payments", "הזמן להשלמת ההזמנה הסתיים והקליניקה שוחררה. יש לבחור שעה מחדש."),
  BOOKING_NOT_PENDING: def("payments", "ההזמנה כבר אינה ממתינה לתשלום. אפשר לבדוק את מצבה בהזמנות שלי."),
  PAYMENT_IN_PROGRESS: def("payments", "יש תשלום בתהליך להזמנה זו. יש להמתין לסיומו ולבדוק את מצב ההזמנה לפני ניסיון נוסף."),
  PRICE_CHANGED: def("payments", "המחיר השתנה מאז שהוצג. יש לבדוק את הסכום ולנסות שוב."),
  PAYMENT_ERROR_UNKNOWN: def(
    "payments",
    "אירעה תקלה ולא ברור אם התשלום הושלם. אין לבצע תשלום נוסף לפני בדיקת מצב ההזמנה או הרכישה.",
  ),
  PURCHASE_UNDER_REVIEW: def("payments", "הרכישה הקודמת עדיין בבדיקה. אין לבצע תשלום נוסף עד לקבלת אישור."),
  RESTART_BLOCKED_PAYMENT_UNKNOWN: def(
    "payments",
    "לא ניתן להתחיל מחדש כרגע, כי עדיין לא ידוע אם הרכישה הקודמת שולמה. כדי למנוע חיוב כפול אין לבצע תשלום נוסף.",
  ),
  PAYMENT_STATE_UNKNOWN: def("payments", "לא ניתן לאמת כרגע את מצב התשלום. אין לבצע תשלום נוסף עד שהמצב יתברר."),
  PAYMENT_VERIFY_FAILED: def("payments", "לא ניתן לאמת את התשלום כרגע. אין לבצע תשלום נוסף."),
  PAYMENT_START_FAILED: def("payments", "לא ניתן לפתוח תשלום כרגע. יש לנסות שוב בעוד רגע."),
  PAYMENT_NOT_FOUND: def("payments", "התשלום לא נמצא."),
  PRICING_UNAVAILABLE: def("payments", "לא ניתן לחשב מחיר לטווח הזמן שנבחר."),
  BOOKING_NOT_FOUND: def("payments", "ההזמנה לא נמצאה."),
  MANUAL_BOOKING_PAYMENTS_OFF: def(
    "payments",
    "הזמנת קליניקה ידנית דורשת הפעלת מנגנון תשלום (כסף או ניצול יתרה). כרגע מנגנון התשלום אינו פעיל בסביבה זו.",
  ),
  ADMIN_CARD_PAYMENT_OFF: def("payments", "תשלום באשראי בהזמנה ידנית אינו פעיל בסביבה זו."),
  DEBT_AMOUNT_CHANGED: def("payments", "סכום החוב השתנה מאז שהוצג. יש לבדוק שוב."),
  DEBT_CONFIRM_REQUIRED: def("payments", "יש לאשר במפורש את יצירת ההזמנה והחוב."),

  // ───────────── משמרות וחידושים ─────────────
  SESSION_SELECT_SLOT: def("sessions", "יש לבחור שעות קבועות ותאריך התחלה כדי לבדוק זמינות ולקבל מחיר."),
  SESSION_CONFLICTS: def("sessions", "חלק מהמועדים שנבחרו אינם פנויים. יש לבחור קליניקה, שעות או תאריך התחלה אחרים."),
  SESSION_ROOM_TAKEN: def("sessions", "הקליניקה תפוסה במפגש אחד או יותר. יש לבחור קליניקה, שעות משמרת או תאריך התחלה אחרים."),
  SESSION_LIMIT: def("sessions", (p) => {
    const max = num(p.max);
    return `הגעתם למספר המשמרות המרבי${max !== undefined ? ` (${max})` : ""}. אפשר להוסיף משמרת רק אחרי סיום או ביטול של משמרת קיימת.`;
  }),
  SESSION_PURCHASE_OPEN: def("sessions", "יש רכישת משמרת פתוחה. יש להמשיך אותה או לבדוק את מצבה לפני רכישה חדשה."),
  SESSION_NOT_RENEWABLE: def("sessions", "לא ניתן לחדש את המשמרת."),
  SESSION_CANCELLED_NOT_RENEWABLE: def("sessions", "משמרת שבוטלה אינה ניתנת לחידוש."),
  RENEW_CONFIRM_REQUIRED: def("sessions", "חידוש משמרת מחייב אישור מפורש."),
  SESSION_NOT_FOUND: def("sessions", "המשמרת לא נמצאה."),
  PURCHASE_NOT_FOUND: def("sessions", "הרכישה לא נמצאה."),
  SESSION_NO_OCCURRENCES: def("sessions", "אין מפגשים בתקופה שנבחרה."),
  SESSION_NOT_ENOUGH_SLOTS: def("sessions", "לא נמצאו מספיק מועדים זמינים להשלמת המשמרת. יש לבחור תאריך התחלה אחר."),
  SESSION_SLOT_UNAVAILABLE: def("sessions", "השעות שנבחרו אינן זמינות למשמרת. יש לבחור שעות אחרות."),
  SESSION_WEEKDAY_INVALID: def("sessions", "היום שנבחר אינו זמין למשמרת."),
  SESSION_START_DATE_INVALID: def("sessions", "תאריך ההתחלה אינו תקין."),
  SESSION_START_DAY_MISMATCH: def("sessions", "היום שנבחר אינו תואם לתאריך ההתחלה."),
  SESSION_ADMIN_ONLY: def("sessions", "משמרת קבועה נקבעת על ידי ההנהלה בלבד."),
  SESSION_PURCHASE_OFFLINE: def("sessions", "רכישת משמרת באתר אינה זמינה כרגע. לרכישת משמרת יש לפנות להנהלה."),

  // ───────────── שגיאות כלליות ─────────────
  GENERIC_ERROR: def("general", "אירעה תקלה והפעולה לא הושלמה. יש לנסות שוב, ואם הבעיה חוזרת, לפנות להנהלה."),
  BAD_REQUEST: def("general", "הבקשה לא התקבלה כראוי. יש לרענן את העמוד ולנסות שוב."),
  REQUEST_ALREADY_USED: def("general", "לא ניתן להמשיך בבקשה זו. יש לבדוק את מצב הרכישה לפני ניסיון נוסף."),
  NETWORK_ERROR: def("general", "אירעה בעיית תקשורת. יש לבדוק את החיבור לאינטרנט ולנסות שוב."),
  NOT_FOUND: def("general", "לא נמצא."),
  USER_NOT_FOUND: def("general", "החשבון לא נמצא."),
} as const satisfies Record<string, Def>;

export type MessageCode = keyof typeof BOOKING_MESSAGES;
export type MessageAudience = "client" | "ivr";

/** הפניה להודעה בקטלוג: קוד יציב + פרמטרים דינמיים. נישאת בתוך השגיאות ומומרת לטקסט רק בשכבת התגובה */
export interface MessageRef {
  code: MessageCode;
  params?: MessageParams;
}

export const MESSAGE_CODES = Object.keys(BOOKING_MESSAGES) as MessageCode[];

export function isMessageCode(value: unknown): value is MessageCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(BOOKING_MESSAGES, value);
}

export function msg(code: MessageCode, params?: MessageParams): MessageRef {
  return params ? { code, params } : { code };
}

export function isMessageRef(value: unknown): value is MessageRef {
  return typeof value === "object" && value !== null && isMessageCode((value as { code?: unknown }).code);
}

/** הטקסט הסופי. audience="ivr" מחזיר ניסוח טלפוני אם הוגדר, ואחרת את הניסוח המשותף */
export function renderMessage(
  ref: MessageRef | MessageCode,
  audience: MessageAudience = "client",
  params?: MessageParams,
): string {
  const r = typeof ref === "string" ? { code: ref, params } : ref;
  const d: Def = BOOKING_MESSAGES[r.code];
  const t = audience === "ivr" && d.ivr ? d.ivr : d.text;
  return typeof t === "function" ? t(r.params ?? {}) : t;
}

/** כל ההודעות לפי קטגוריה (לתיעוד ולבדיקות) */
export function messagesByCategory(): Record<MessageCategory, MessageCode[]> {
  const out: Record<MessageCategory, MessageCode[]> = {
    account: [],
    availability: [],
    rooms: [],
    packages: [],
    payments: [],
    sessions: [],
    general: [],
  };
  for (const code of MESSAGE_CODES) out[(BOOKING_MESSAGES[code] as Def).category].push(code);
  return out;
}

/** גוף תגובת API אחיד לחסימה: error = הטקסט, code = הקוד היציב */
export function messageBody(ref: MessageRef | MessageCode, params?: MessageParams) {
  const r = typeof ref === "string" ? msg(ref, params) : ref;
  return { error: renderMessage(r), code: r.code };
}

/** גוף תגובה לשגיאת הזמנה (BookingError): הטקסט, ו-code יציב כשההודעה באה מהקטלוג */
export function bookingErrorBody(err: { message: string; code?: string }): { error: string; code?: string } {
  return err.code ? { error: err.message, code: err.code } : { error: err.message };
}

/**
 * הודעה אחרי ניסיון תשלום שנכשל בלי תשובה ברורה מהשרת (רשת, תשובה ריקה): מצב התשלום אינו ידוע, ולכן לעולם לא מוצגת
 * הודעה כללית שמעודדת "לנסות שוב". תשובת שרת ברורה (למשל HOLD_EXPIRED) מוצגת כפי שהיא.
 */
export function paymentAttemptError(res: { status: number; data: { error?: string } }): string {
  if (res.status === 0 || !res.data.error) return renderMessage("PAYMENT_ERROR_UNKNOWN");
  return res.data.error;
}
