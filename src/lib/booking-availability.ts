/**
 * איזו הודעת אי-זמינות מוצגת במסך ההזמנה. לוגיקה טהורה (ללא שרת וללא DOM), לתצוגה בלבד:
 * ההרשאות ומגבלות ההזמנה נאכפות בשרת.
 */
import { renderMessage } from "@/lib/booking-messages";
import {
  activityMatches,
  explainUnavailable,
  formatMinutes,
  isClosedDate,
  type BookingTrack,
  type ResolvedDay,
} from "@/lib/opening-hours";
import { combineDateAndTime, WEB_BOOKING_DURATION_MINUTES } from "@/lib/slots";

export type BusyRange = { startTime: string; endTime: string };

type DayContext = {
  date: string;
  /** null = שעות הפעילות עדיין נטענות */
  day: ResolvedDay | null;
  track?: BookingTrack;
  now: Date;
};

const startOf = (date: string, startMinutes: number) => combineDateAndTime(date, formatMinutes(startMinutes));

export function overlapsBusy(date: string, startMinutes: number, busy: BusyRange[]): boolean {
  const start = startOf(date, startMinutes);
  const end = new Date(start.getTime() + WEB_BOOKING_DURATION_MINUTES * 60000);
  return busy.some((b) => start < new Date(b.endTime) && end > new Date(b.startTime));
}

/** מדוע שעת התחלה אינה זמינה בתאריך הנבחר (בלי תפוסה), או null */
export function startTimeReason({ date, day, track, now }: DayContext, startMinutes: number): string | null {
  if (!day) return renderMessage("HOURS_LOADING");
  // כמו בשרת (validateTimeRange): שעה שתחילתה כבר חלפה
  if (startOf(date, startMinutes).getTime() < now.getTime()) return renderMessage("PAST_TIME");
  if (!explainUnavailable(day, startMinutes, startMinutes + WEB_BOOKING_DURATION_MINUTES, track)) return null;
  // ההסבר הפנימי (כולל המסלול) אינו מוצג: מציגים רק את ההודעה המרכזית המתאימה
  return dayClosedReason(date, day) ?? renderMessage(day.windows.length === 0 ? "NO_ACTIVITY_DAY" : "OUTSIDE_HOURS");
}

function dayClosedReason(date: string, day: ResolvedDay): string | null {
  if (!day.closed) return null;
  return isClosedDate(date)
    ? renderMessage("SHABBAT_CLOSED")
    : renderMessage("DAY_CLOSED", "client", { note: day.note ?? undefined });
}

/** האם יש בחדר לפחות שעה עגולה אחת בתאריך שאפשר להזמין בפועל: לא עברה, בתוך שעות המסלול ולא תפוסה */
export function hasBookableStart(context: DayContext, busy: BusyRange[]): boolean {
  if (!context.day?.windows.some((w) => activityMatches(w.activity, context.track))) return false;
  for (let minutes = 0; minutes + WEB_BOOKING_DURATION_MINUTES <= 24 * 60; minutes += 60) {
    if (startTimeReason(context, minutes) === null && !overlapsBusy(context.date, minutes, busy)) return true;
  }
  return false;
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
  const { date, day, startMinutes, roomBusy, otherRoomsBusy } = context;
  const selected = startTimeReason(context, startMinutes);
  if (!day) return selected;
  const closed = dayClosedReason(date, day);
  if (closed) return closed;
  // לפני שהתפוסה נטענה אין לדעת אם נשארה שעה: לא ממליצים על שעה אחרת
  if (!roomBusy) return selected === null ? null : renderMessage("HOURS_LOADING");
  if (hasBookableStart(context, roomBusy)) return selected;
  // אין שעה אפילו בלי תפוסה (הכול עבר או מחוץ לפעילות): אין צורך לבדוק חדרים אחרים
  if (!hasBookableStart(context, [])) return renderMessage("NO_ACTIVITY_DAY");
  if (!otherRoomsBusy) return renderMessage("HOURS_LOADING");
  if (!otherRoomsBusy.some((busy) => hasBookableStart(context, busy))) return renderMessage("NO_ACTIVITY_DAY");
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
