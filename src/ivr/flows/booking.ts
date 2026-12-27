import type { RoomKey } from "@/generated/prisma/client";
import { loadDay } from "@/lib/opening-hours-db";
import { closedDayViolation, jerusalemParts } from "@/lib/opening-hours";
import { jerusalemTodayIso, jerusalemWallInstant } from "@/lib/jerusalem-time";
import { BookingError } from "@/lib/booking-error";
import { msg, renderMessage } from "@/lib/booking-messages";
import { ROOM_LABELS } from "@/lib/rooms";
import { findAutoClinic } from "@/lib/auto-clinic";
import { bookingBlockBody } from "@/lib/profile";
import { mustVerifyEmail } from "@/lib/email-verification-policy";
import { findOwnHold, isSameSlot } from "@/lib/booking";
import { balanceCoversSlot, holdRoom, quoteHold, confirmBookingFromBalance, startBookingPayment, finalizeBookingPayment } from "@/lib/payments/booking-payment";
import { entryCodeSpeech } from "@/ivr/entry-code";
import { isWorkshopRoom } from "@/lib/payments/pricing";
import { isAutoRefundEligible } from "@/lib/payments/policy";
import { Nav } from "@/ivr/engine";
import { committing } from "@/ivr/errors";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";
import { releaseHold } from "@/ivr/flows/leftovers";
import { simulatePayment } from "@/ivr/flows/payment-sim";
import { playExcerpt } from "@/ivr/flows/legal";
import { resolveDayMonth } from "@/ivr/flows/booking-date";
import { balanceMinutes, loadAvailability, HOUR, ROOM_KEYS_BY_DIGIT, type SlotState } from "@/ivr/flows/booking-availability";

/** שם הקליניקה להקראה, בלי ההסבר בסוגריים */
export const roomName = (key: RoomKey) => ROOM_LABELS[key].replace(/\s*\(.*\)\s*$/, "").replace("1+2", "1 ו2 יחד");

export const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 24 * HOUR).toISOString().slice(0, 10);

/** זכאות להזמנה, כמו בנתיבי האתר. מחזיר את הנוסח לטלפון, או null. חשבון בלי דואר אלקטרוני (הרשמה בטלפון) זכאי */
async function eligibilityProblem(s: Session): Promise<string | null> {
  const user = await currentUser(s);
  if (user.status !== "APPROVED") return renderMessage("NOT_APPROVED", "ivr");
  if (mustVerifyEmail(user) || user.mustChangePassword || bookingBlockBody(user)) return "יש להשלים פרטים באתר, או לפנות לשירות 9";
  return null;
}

/** תאריך להקראה. שנה נאמרת רק כשאינה השנה הנוכחית */
function spokenDay(at: Date): string {
  const year = jerusalemParts(at).date.slice(0, 4);
  return year === jerusalemTodayIso().slice(0, 4) ? say.dayAndDate(at) : `${say.dayAndDate(at)} ${year}`;
}

const timeRange = (start: Date) => `משעה ${say.clock(start)} עד ${say.clock(new Date(start.getTime() + HOUR))}`;

/**
 * שלב בתהליך. run מחזיר את השלב הבא; כוכבית (או שלוש הקשות שגויות) מחזירה ל-back עם הנתונים שכבר נבחרו.
 * back=null: כוכבית יוצאת מהשלוחה. "again" = הזמנה נוספת.
 */
type Next = Step | "again";
type Step = { back: Step | null; run: () => Promise<Next> };

function step(back: Step | null, run: (self: Step) => Promise<Next>): Step {
  const self: Step = { back, run: () => run(self) };
  return self;
}

function dayMenu(s: Session): Step {
  return step(null, async (self) => {
    const key = await s.d.menu("להיום 1, למחר 2, למחרתיים 3, לתאריך אחר 4", ["1", "2", "3", "4"]);
    if (key === "4") return dateEntry(s, self);
    return openDay(s, addDays(jerusalemTodayIso(), Number(key) - 1), self, self);
  });
}

function dateEntry(s: Session, days: Step): Step {
  return step(days, async (self) => {
    const picked = await s.d.number("הקישו יום וחודש בארבע ספרות", 4, (raw) => (raw.length === 4 ? resolveDayMonth(raw, jerusalemTodayIso()) : null), {
      autoSubmit: true,
      zeroToMain: true,
    });
    if ("past" in picked) {
      s.d.say("התאריך שהוקש כבר עבר, יש לבחור תאריך מהיום ואילך");
      return self;
    }
    return openDay(s, picked.iso, self, days);
  });
}

/** יום פתוח ממשיך לשעה; שבת או יום סגור נאמרים וחוזרים לבחירת היום */
async function openDay(s: Session, iso: string, from: Step, days: Step): Promise<Step> {
  const noon = jerusalemWallInstant(iso, 12 * 60);
  const shabbat = closedDayViolation(noon, new Date(noon.getTime() + HOUR));
  if (shabbat) {
    s.d.say(renderMessage(shabbat, "ivr"));
    return days;
  }
  const day = await loadDay(iso);
  if (day.closed) {
    s.d.say(renderMessage(msg("DAY_CLOSED", { note: day.note ?? undefined }), "ivr"));
    return days;
  }
  return hourEntry(s, iso, from, days);
}

function hourEntry(s: Session, iso: string, back: Step, days: Step): Step {
  return step(back, async (self) => {
    const hour = await s.d.number("הקישו את שעת ההתחלה בשתי ספרות", 2, (raw) => (raw.length === 2 && Number(raw) <= 23 ? Number(raw) : null), {
      autoSubmit: true,
      zeroToMain: true,
    });
    const start = jerusalemWallInstant(iso, hour * 60);
    const state = (await loadAvailability(s, iso, 1))(start);
    return state.bookable.length ? roomMenu(s, start, self, days, back) : alternatives(s, start, state, self, days, back);
  });
}

/** למה אין מה להזמין בשעה: עברה, מחוץ לפעילות או יום סגור; אין יתרה מתאימה; או תפוסה. סיבה אחת בלבד */
function unavailableReason(start: Date, state: SlotState): string {
  if (state.blocked) return state.blocked.ivrMessage();
  if (state.free.length) return renderMessage(msg("INSUFFICIENT_BALANCE", { workshop: state.free.every(isWorkshopRoom) }), "ivr");
  return `אין קליניקה פנויה בשעה ${say.clock(start)}`;
}

/** עד 3 שעות חלופיות: קודם באותו יום לפי קרבה, ואם חסר עד 7 ימים קדימה */
async function findAlternatives(s: Session, iso: string, hour: number): Promise<Date[]> {
  const stateAt = await loadAvailability(s, iso, 8);
  const found: Date[] = [];
  for (let offset = 0; offset <= 7 && found.length < 3; offset++) {
    const day = addDays(iso, offset);
    const hours = [...Array(24).keys()]
      .filter((h) => offset > 0 || h !== hour)
      .sort((a, b) => Math.abs(a - hour) - Math.abs(b - hour) || a - b);
    for (const h of hours) {
      const start = jerusalemWallInstant(day, h * 60);
      if (stateAt(start).bookable.length) found.push(start);
      if (found.length >= 3) break;
    }
  }
  return found;
}

/** הסיבה נאמרת פעם אחת; בחזרה לשלב בכוכבית מושמעות רק החלופות */
function alternatives(s: Session, requested: Date, state: SlotState, back: Step, days: Step, dateStep: Step): Step {
  let reason: string | null = unavailableReason(requested, state);
  const { date: iso, minutes } = jerusalemParts(requested);
  return step(back, async (self) => {
    const options = await findAlternatives(s, iso, Math.floor(minutes / 60));
    if (reason) s.d.say(reason);
    reason = null;
    if (!options.length) {
      await s.d.menu("לא נמצאה שעה פנויה בשבוע הקרוב, לתאריך אחר הקישו 4", ["4"]);
      return days;
    }
    const spoken = options.map((at, i) => {
      const target = jerusalemParts(at).date === iso ? `לשעה ${say.clock(at)}` : `ל${spokenDay(at)} בשעה ${say.clock(at)}`;
      return `${target} הקישו ${i + 1}`;
    });
    const key = await s.d.menu(`${spoken.join(", ")}, ליום אחר הקישו 4`, [...options.map((_, i) => String(i + 1)), "4"]);
    return key === "4" ? days : roomMenu(s, options[Number(key) - 1], self, days, dateStep);
  });
}

/** תפריט אחד: 7 בחירה אוטומטית (קפסולות 1–4), 1–4 קפסולות, 5 היחידות 1+2, 6 סדנאות. רק מה שפנוי, במקשים קבועים */
function roomMenu(s: Session, start: Date, back: Step, days: Step, dateStep: Step): Step {
  return step(back, async (self) => {
    const { date: iso } = jerusalemParts(start);
    const state = (await loadAvailability(s, iso, 1))(start);
    if (!state.bookable.length) return alternatives(s, start, state, back, days, dateStep);
    const offered = ROOM_KEYS_BY_DIGIT.filter(([, key]) => state.bookable.includes(key));
    const regular = offered.filter(([n]) => Number(n) <= 4).map(([, key]) => key);
    const prompt = [...(regular.length ? ["לבחירה אוטומטית הקישו 7"] : []), ...offered.map(([n, key]) => `ל${roomName(key)} הקישו ${n}`)].join(", ");
    const digit = await s.d.menu(prompt, [...offered.map(([n]) => n), ...(regular.length ? ["7"] : [])]);
    let room = offered.find(([n]) => n === digit)?.[1];
    if (!room) {
      const picked = await findAutoClinic({ userId: s.userId, startTime: start, endTime: new Date(start.getTime() + HOUR) });
      room = picked && regular.includes(picked) ? picked : regular[0];
    }
    // "לשינוי" חוזר להקשת השעה, וכוכבית משם לבחירת התאריך כמו בפעם הראשונה
    return summary(s, start, room, self, hourEntry(s, iso, dateStep, days));
  });
}

const KEPT = "הקפסולה שהייתה שמורה עבורך נשארת שמורה";

/**
 * לפני החזקה חדשה: ללקוח שמירה זמנית אחת. שמירה עם תשלום פתוח אינה משוחררת, ומועד אחר מחליף אותה רק אחרי
 * אישור מפורש וכשאפשר להשלים את ההזמנה החדשה בקו. לאותו מועד ממשיכים בה בלי שאלה.
 */
async function confirmReplaceHold(s: Session, roomKey: RoomKey, startTime: Date, endTime: Date): Promise<void> {
  const own = await findOwnHold(s.userId);
  if (!own) return;
  if (own.paymentOpen) {
    s.d.say(renderMessage("HOLD_PAYMENT_OPEN", "ivr"));
    throw new Nav("main");
  }
  if (isSameSlot(own, { roomKey, startTime, endTime })) return;
  if (!s.payments.cashBooking && !(await balanceCoversSlot(s.userId, { roomKey, startTime, endTime }))) {
    s.d.say(`${renderMessage(msg("INSUFFICIENT_BALANCE", { workshop: isWorkshopRoom(roomKey) }), "ivr")}, ${KEPT}`);
    throw new Nav("main");
  }
  const key = await s.d.menu(
    `יש לך קליניקה שמורה, ${roomName(own.room.key)}, ${spokenDay(own.startTime)}, משעה ${say.clock(own.startTime)} עד ${say.clock(own.endTime)}, המשך להזמנה החדשה ישחרר אותה, להמשך 1, להשארת השמורה 2`,
    ["1", "2"],
  );
  if (key === "2") {
    s.d.say(KEPT);
    throw new Nav("main");
  }
}

/** החזקה, סיכום, אישור ותשלום. change = השלב של "לשינוי" (הקשת שעה) */
function summary(s: Session, start: Date, roomKey: RoomKey, back: Step, change: Step): Step {
  return step(back, async () => {
    const end = new Date(start.getTime() + HOUR);
    let holdId: string;
    // שמירה שקדמה לשלב הזה (מהאתר או מהקו): ממשיכים בה, והיא לא משוחררת ביציאה
    let resumed: Date | null = null;
    try {
      await confirmReplaceHold(s, roomKey, start, end);
      const held = await holdRoom({ userId: s.userId, roomKey, startTime: start, endTime: end, source: "IVR" });
      holdId = held.id;
      if (held.resumed) resumed = held.holdExpiresAt;
    } catch (err) {
      // נתפסה בינתיים: אומרים, ומציעים את מה שנשאר. שאר השגיאות (למשל מגבלת החזקות) מטופלות בתפריט הראשי
      if (!(err instanceof BookingError) || err.code !== "ROOM_TAKEN") throw err;
      s.d.say(err.ivrMessage());
      return back;
    }
    let confirmed = false;
    try {
      const outcome = await summarizeAndConfirm(s, holdId, roomKey, start, resumed);
      if (outcome === "room") return back;
      if (outcome === "change") return change;
      confirmed = true;
    } finally {
      // כל יציאה בלי אישור (כולל כוכבית וניתוק) משחררת את ההחזקה שנוצרה כאן
      if (!confirmed && !resumed) await releaseHold(s, holdId);
    }
    return success(s, roomKey, start);
  });
}

async function summarizeAndConfirm(s: Session, appointmentId: string, roomKey: RoomKey, start: Date, resumed: Date | null): Promise<"confirmed" | "room" | "change"> {
  const { d } = s;
  const provider = s.payments.provider!;
  let useBalance = true;
  for (;;) {
    const quote = await quoteHold({ appointmentId, userId: s.userId, useBalance });
    if (!quote.fullyCoveredByBalance && !s.payments.cashBooking) {
      await d.menu("אין מספיק שעות לקליניקה זו, לבחירה אחרת 1", ["1"]);
      return "room";
    }
    const discount = quote.discountAgorot > 0 ? ", כולל הנחה" : "";
    const balances = await balanceMinutes(s);
    const left = balances[isWorkshopRoom(roomKey) ? "workshop" : "regular"] - quote.packageMinutes;
    const used = `${say.counted(quote.packageMinutes, "תנוכה", "ינוכו")} מהיתרה`;
    const remaining = left > 0 ? say.counted(left, "תישאר", "יישארו") : "לא תישאר יתרה";
    let payment: string;
    let cashOption: string | null = null;
    if (quote.fullyCoveredByBalance) {
      payment = `${used}, ${remaining}`;
      if (s.payments.cashBooking) cashOption = "לתשלום בכסף במקום זאת 5";
    } else if (quote.packageMinutes > 0) {
      payment = `${used} ועוד ${say.money(quote.cashAgorot)} לתשלום${discount}, ${remaining}`;
      cashOption = "לתשלום הכל בכסף 5";
    } else {
      payment = `לתשלום ${say.money(quote.cashAgorot)}${discount}`;
    }
    const warning = isAutoRefundEligible({ startTime: start, now: new Date() }) ? "" : ", שימו לב, ההזמנה בתוך 24 שעות, וביטולה לא יזכה בהחזר";
    let key: string;
    try {
      key = await d.menu(
        `${resumed ? `${renderMessage("HOLD_RESERVED", "ivr")}, נותרו ${say.duration(Math.max(1, Math.ceil((resumed.getTime() - Date.now()) / 60_000)))} להשלמת ההזמנה, ` : ""}${roomName(roomKey)}, ${spokenDay(start)}, ${timeRange(start)}, ${payment}${warning}, לאישור לפי התקנון והמדיניות 1, לשינוי 3, לביטול 4, למדיניות 2${cashOption ? `, ${cashOption}` : ""}`,
        cashOption ? ["1", "2", "3", "4", "5"] : ["1", "2", "3", "4"],
      );
    } catch (err) {
      // כוכבית אחרי "לתשלום בכסף" חוזרת לסיכום מהיתרה
      if (!(err instanceof Nav) || err.to !== "back" || useBalance) throw err;
      useBalance = true;
      continue;
    }
    if (key === "2") {
      try {
        await playExcerpt(d, "booking");
      } catch (err) {
        if (!(err instanceof Nav) || err.to !== "back") throw err;
      }
      continue;
    }
    if (key === "3") return "change";
    if (key === "4") {
      d.say(resumed ? `לא בוצעה הזמנה, ${KEPT}` : "לא בוצעה הזמנה");
      throw new Nav("main");
    }
    if (key === "5") {
      useBalance = false;
      continue;
    }

    const problem = await eligibilityProblem(s);
    if (problem) {
      d.say(problem);
      throw new Nav("main");
    }
    const fresh = await quoteHold({ appointmentId, userId: s.userId, useBalance });
    if (fresh.cashAgorot !== quote.cashAgorot || fresh.packageMinutes !== quote.packageMinutes) {
      d.say("הנתונים השתנו");
      continue;
    }
    if (fresh.fullyCoveredByBalance) {
      await committing(confirmBookingFromBalance({ appointmentId, userId: s.userId, provider }));
      return "confirmed";
    }
    const started = await startBookingPayment({ appointmentId, userId: s.userId, provider, useBalance });
    let paid: boolean;
    try {
      paid = await simulatePayment(s, started.providerPaymentId, started.amountAgorot);
    } catch (err) {
      // כוכבית במסך התשלום חוזרת לסיכום
      if (!(err instanceof Nav) || err.to !== "back") throw err;
      continue;
    }
    if (!paid) {
      d.say("לא בוצעה הזמנה");
      throw new Nav("main");
    }
    const { outcome } = await committing(finalizeBookingPayment({ paymentId: started.paymentId, provider }));
    if (outcome === "CONFIRMED" || outcome === "ALREADY_CONFIRMED") return "confirmed";
    d.say("התשלום לא בוצע, לא חויבתם");
    throw new Nav("main");
  }
}

function success(s: Session, roomKey: RoomKey, start: Date): Step {
  let first: string | undefined;
  return step(null, async (self) => {
    // קוד הכניסה נאמר רק בהודעת האישור הראשונה, לא אחרי חזרה מפרטי ההזמנה
    first ??= ["הזמנתכם אושרה בהצלחה", await entryCodeSpeech(), "לפרטי ההזמנה הקישו 1"].filter(Boolean).join(", ");
    const key = await s.d.menu(`${first}, להזמנה נוספת הקישו 2, לתפריט הראשי הקישו 0`, ["1", "2"]);
    if (key === "2") return "again";
    s.d.say(`${roomName(roomKey)}, ${spokenDay(start)}, ${timeRange(start)}`);
    first = "לשמיעה חוזרת הקישו 1";
    return self;
  });
}

/** שלוחה 1 */
export async function booking(s: Session): Promise<void> {
  const { d } = s;
  for (;;) {
    if (!s.payments.provider) {
      d.say("השירות אינו זמין כרגע, לשירות לקוחות 9");
      return;
    }
    const problem = await eligibilityProblem(s);
    if (problem) {
      d.say(problem);
      return;
    }
    if (!s.payments.cashBooking) {
      const balances = await balanceMinutes(s);
      if (balances.regular < 60 && balances.workshop < 60) {
        d.say("אין בכרטיסייה שעות להזמנה, לרכישת כרטיסייה בתפריט הראשי 3, לשירות 9");
        return;
      }
    }

    let current: Next = dayMenu(s);
    while (current !== "again") {
      const active: Step = current;
      try {
        current = await active.run();
      } catch (err) {
        if (!(err instanceof Nav) || err.to !== "back" || !active.back) throw err;
        current = active.back;
      }
    }
  }
}
