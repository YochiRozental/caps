/**
 * איזו הודעת אי-זמינות מוצגת במסך ההזמנה. לוגיקה טהורה (ללא שרת וללא DOM), לתצוגה בלבד:
 * ההרשאות ומגבלות ההזמנה נאכפות בשרת.
 */
import { renderMessage } from "@/lib/booking-messages";
import {
  activityMatches,
  explainUnavailable,
  formatMinutes,
  jerusalemParts,
  type BookingTrack,
  type ResolvedDay,
} from "@/lib/opening-hours";
import { CONFLICTING_ROOM_KEYS } from "@/lib/rooms";
import { combineDateAndTime, DEFAULT_WEB_DURATION_MINUTES, WEB_DURATION_OPTIONS } from "@/lib/slots";
import type { RoomKey } from "@/generated/prisma/client";

export type BusyRange = { startTime: string; endTime: string };

type DayContext = {
  date: string;
  /** null = שעות הפעילות עדיין נטענות */
  day: ResolvedDay | null;
  track?: BookingTrack;
  now: Date;
  /** משך ההזמנה שנבחר; בלעדיו — שעה */
  durationMinutes?: number;
};

const durationOf = (context: { durationMinutes?: number }) => context.durationMinutes ?? DEFAULT_WEB_DURATION_MINUTES;

const startOf = (date: string, startMinutes: number) => combineDateAndTime(date, formatMinutes(startMinutes));

export function overlapsBusy(
  date: string,
  startMinutes: number,
  busy: BusyRange[],
  durationMinutes: number = DEFAULT_WEB_DURATION_MINUTES,
): boolean {
  const start = startOf(date, startMinutes);
  const end = new Date(start.getTime() + durationMinutes * 60000);
  return busy.some((b) => start < new Date(b.endTime) && end > new Date(b.startTime));
}

/** מדוע שעת התחלה אינה זמינה בתאריך הנבחר (בלי תפוסה), או null */
export function startTimeReason(context: DayContext, startMinutes: number): string | null {
  const { date, day, track, now } = context;
  if (!day) return renderMessage("HOURS_LOADING");
  // כמו בשרת (validateTimeRange): שעה שתחילתה כבר חלפה
  if (startOf(date, startMinutes).getTime() < now.getTime()) return renderMessage("PAST_TIME");
  const endMinutes = startMinutes + durationOf(context);
  if (!explainUnavailable(day, startMinutes, endMinutes, track)) return null;
  // ההסבר הפנימי (כולל המסלול) אינו מוצג: מציגים רק את ההודעה המרכזית המתאימה
  const closed = dayClosedReason(day);
  if (closed) return closed;
  // בלי אף שעה שמותרת למשתמש בתאריך, לא מציעים לבחור שעה אחרת (גם לא בערב או במוצאי שבת וחג)
  if (!day.windows.some((w) => activityMatches(w.activity, track))) return renderMessage("NO_ACTIVITY_DAY");
  return limitReason(day.limit, startMinutes, endMinutes) ?? renderMessage("OUTSIDE_HOURS");
}

function dayClosedReason(day: ResolvedDay): string | null {
  if (!day.closed) return null;
  if (day.limit?.kind === "CLOSED" && day.limit.note === "יום טוב") return renderMessage("CHAG_CLOSED");
  if (day.limit?.kind === "CLOSED" || day.note === "יום שבת") return renderMessage("SHABBAT_CLOSED");
  return renderMessage("DAY_CLOSED", "client", { note: day.note ?? undefined });
}

/** שעה שנחסמה בגלל ערב או מוצאי שבת/חג */
function limitReason(limit: ResolvedDay["limit"], startMinutes: number, endMinutes: number): string | null {
  if (limit?.latestEndMinutes !== undefined && endMinutes > limit.latestEndMinutes) return renderMessage("EREV_EARLY_END");
  if (limit?.earliestStartMinutes !== undefined && startMinutes < limit.earliestStartMinutes)
    return renderMessage("MOTZAEI_NOT_YET", "client", { from: formatMinutes(limit.earliestStartMinutes) });
  return null;
}

/** האם יש בחדר לפחות שעה עגולה אחת בתאריך שאפשר להזמין בפועל: לא עברה, בתוך שעות המסלול ולא תפוסה */
export function hasBookableStart(context: DayContext, busy: BusyRange[]): boolean {
  if (!context.day?.windows.some((w) => activityMatches(w.activity, context.track))) return false;
  const duration = durationOf(context);
  for (let minutes = 0; minutes + duration <= 24 * 60; minutes += 60) {
    if (startTimeReason(context, minutes) === null && !overlapsBusy(context.date, minutes, busy, duration)) return true;
  }
  return false;
}

/** הרגע הנתון בשעון ישראל, מעוגל כלפי מעלה לשעה שלמה (בדקות מחצות; אחרי 23:00 התוצאה היא 24:00) */
function nextFullHour(now: Date): number {
  // הפרש אזור הזמן הוא בדקות שלמות, ולכן שארית הדקה זהה בכל אזור זמן
  const partialMinute = now.getTime() % 60000 > 0 ? 1 : 0;
  return Math.ceil((jerusalemParts(now).minutes + partialMinute) / 60) * 60;
}

/**
 * שעת ההתחלה שמוצגת כל עוד המשתמש לא בחר בעצמו: השעה הנוכחית בעיגול כלפי מעלה, ואם היא אינה אפשרית בתאריך —
 * השעה האפשרית הקרובה אליה ביותר (בשוויון — המאוחרת). כשאין אף שעה אפשרית, או ששעות הפעילות טרם נטענו,
 * נשארת השעה המעוגלת, וההודעות הקיימות מסבירות מדוע אינה זמינה. תפוסת החדר אינה משפיעה.
 */
export function defaultStartMinutes(context: DayContext): number {
  const preferred = nextFullHour(context.now);
  const duration = durationOf(context);
  let nearest: number | null = null;
  for (let minutes = 0; minutes + duration <= 24 * 60; minutes += 60) {
    if (startTimeReason(context, minutes) !== null) continue;
    if (nearest === null || Math.abs(minutes - preferred) <= Math.abs(nearest - preferred)) nearest = minutes;
  }
  return nearest ?? Math.min(preferred, 24 * 60 - duration);
}

/** ההזמנות שחוסמות קליניקה מתוך תפוסת היום כולו (כולל החדר המשולב, לפי CONFLICTING_ROOM_KEYS) */
export function roomBusyOf<T extends BusyRange & { room: { key: RoomKey } }>(dayBusy: T[], roomKey: RoomKey): T[] {
  return dayBusy.filter((b) => CONFLICTING_ROOM_KEYS[roomKey].includes(b.room.key));
}

/**
 * המשכים שאפשר להזמין משעת ההתחלה שנבחרה: בתוך שעות הפעילות והמסלול, ויש לפחות קליניקה פעילה אחת פנויה לכל אורכם.
 * roomsBusy = תפוסת כל אחת מהקליניקות הפעילות; null כל עוד היא נטענת (אז נבדקות רק שעות הפעילות).
 */
export function availableDurations(context: DayContext, startMinutes: number, roomsBusy: BusyRange[][] | null): number[] {
  return WEB_DURATION_OPTIONS.map((o) => o.minutes).filter(
    (durationMinutes) =>
      startTimeReason({ ...context, durationMinutes }, startMinutes) === null &&
      (roomsBusy === null || roomsBusy.some((busy) => !overlapsBusy(context.date, startMinutes, busy, durationMinutes))),
  );
}

/** תפוסת הקליניקות החלופיות שאפשר להמליץ עליהן: קליניקה מושבתת אינה חלופה */
export function activeRoomsBusy<K>(rooms: { key: K; busy: BusyRange[] }[], inactive: readonly K[]): BusyRange[][] {
  return rooms.filter((room) => !inactive.includes(room.key)).map((room) => room.busy);
}

/**
 * הודעת המועד, לפי סדר הקדימויות: אין אף שעה להזמנה בתאריך ← תאריך אחר; אחרת הסיבה של השעה שנבחרה.
 * null = אין חסימה מצד המועד (תפוסה של השעה שנבחרה מטופלת בנפרד).
 * roomBusy / otherRoomsBusy = null כל עוד התפוסה נטענת; otherRoomsBusy נדרש רק כשבחדר הנבחר לא נשארה שעה.
 */
export function timeBlockReason(
  context: DayContext & {
    startMinutes: number;
    roomBusy: BusyRange[] | null;
    otherRoomsBusy: BusyRange[][] | null;
  },
): string | null {
  const { day, startMinutes, roomBusy, otherRoomsBusy } = context;
  const selected = startTimeReason(context, startMinutes);
  if (!day) return selected;
  const closed = dayClosedReason(day);
  if (closed) return closed;
  // לפני שהתפוסה נטענה אין לדעת אם נשארה שעה: לא ממליצים על שעה אחרת
  if (!roomBusy) return selected === null ? null : renderMessage("HOURS_LOADING");
  if (hasBookableStart(context, roomBusy)) return selected;
  // אין שעה למשך הזה: אם לשעה בודדת עוד יש מקום, ההמלצה היא משך קצר יותר ולא תאריך אחר
  const oneHour = { ...context, durationMinutes: DEFAULT_WEB_DURATION_MINUTES };
  const longer = durationOf(context) > DEFAULT_WEB_DURATION_MINUTES;
  const nothing = (rooms: BusyRange[][]) =>
    renderMessage(longer && rooms.some((busy) => hasBookableStart(oneHour, busy)) ? "DURATION_UNAVAILABLE" : "NO_ACTIVITY_DAY");
  // אין שעה אפילו בלי תפוסה (הכול עבר או מחוץ לפעילות): אין צורך לבדוק חדרים אחרים
  if (!hasBookableStart(context, [])) return nothing([[]]);
  if (!otherRoomsBusy) return renderMessage("HOURS_LOADING");
  if (!otherRoomsBusy.some((busy) => hasBookableStart(context, busy))) return nothing([roomBusy, ...otherRoomsBusy]);
  // יש שעות רק בקליניקה אחרת: בחירת שעה אחרת בחדר הזה לא תועיל. תפוסה של השעה שנבחרה מוצגת כ-ROOM_TAKEN
  return selected === null ? null : renderMessage("ROOM_UNAVAILABLE");
}

/**
 * ההודעה היחידה בסרגל התחתון. חוסר התחברות והמתנה לאישור מנהל קודמים לכל סיבה אחרת: תיקון התאריך או השעה לא יאפשר
 * להזמין. אחריהם קליניקה מושבתת (גם שינוי תאריך או שעה לא יועיל; כשל בבחירה האוטומטית מוצג במקומה, כדי שהמשתמש
 * יראה את תוצאת החיפוש), ואז: תאריך, מועד, שעת התחלה, בחירה אוטומטית, תפוסה, ואחרונה תשובת השרת על ניסיון ההזמנה.
 */
export function bookingBlockReason(state: {
  signedOut: boolean;
  pendingApproval: { missingDetails: boolean } | null;
  roomInactive: boolean;
  dateDraftInvalid: boolean;
  timeReason: string | null;
  rangeError: string | null;
  autoStale: boolean;
  autoErrorText: string | null;
  conflict: boolean;
  profileIncomplete: boolean;
  error: string | null;
}): string | null {
  if (state.signedOut) return renderMessage("SIGNED_OUT");
  if (state.pendingApproval)
    return renderMessage(state.pendingApproval.missingDetails ? "AWAITING_APPROVAL_DETAILS" : "AWAITING_APPROVAL");
  if (state.roomInactive && !state.autoErrorText) return renderMessage("ROOM_UNAVAILABLE");
  if (state.dateDraftInvalid) return renderMessage("SELECT_VALID_DATE");
  if (state.timeReason !== null) return state.timeReason;
  if (state.rangeError) return state.rangeError;
  if (state.autoStale) return renderMessage("AUTO_PICK_STALE");
  if (state.autoErrorText) return state.autoErrorText;
  if (state.conflict) return renderMessage("ROOM_TAKEN");
  if (state.profileIncomplete) return renderMessage("ACCOUNT_SETUP_PENDING");
  return state.error;
}
