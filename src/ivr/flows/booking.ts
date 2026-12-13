import type { RoomKey } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { blockingAppointmentWhere, validateTimeRange } from "@/lib/booking";
import { assertBookable, loadDay } from "@/lib/opening-hours-db";
import { closedDayViolation, jerusalemParts } from "@/lib/opening-hours";
import { jerusalemTodayIso, jerusalemWallInstant } from "@/lib/jerusalem-time";
import { BookingError } from "@/lib/booking-error";
import { msg, renderMessage } from "@/lib/booking-messages";
import { CONFLICTING_ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";
import { ensureRooms } from "@/lib/rooms-db";
import { findAutoClinic } from "@/lib/auto-clinic";
import { bookingBlockBody } from "@/lib/profile";
import { mustVerifyEmail } from "@/lib/email-verification-policy";
import { holdRoom, quoteHold, confirmBookingFromBalance, startBookingPayment, finalizeBookingPayment } from "@/lib/payments/booking-payment";
import { balanceMinutesFor, isWorkshopRoom } from "@/lib/payments/pricing";
import { loadUsableBalances } from "@/lib/payments/balances";
import { isAutoRefundEligible } from "@/lib/payments/policy";
import { Nav } from "@/ivr/engine";
import { committing } from "@/ivr/errors";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";
import { releaseHold } from "@/ivr/flows/leftovers";
import { simulatePayment } from "@/ivr/flows/payment-sim";
import { playExcerpt } from "@/ivr/flows/legal";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** שם הקליניקה להקראה, בלי ההסבר בסוגריים */
export const roomName = (key: RoomKey) => ROOM_LABELS[key].replace(/\s*\(.*\)\s*$/, "").replace("1+2", "1 ו2 יחד");

/** מקש קבוע לכל קליניקה (כמו בעץ השלוחות); מושמעות רק הפנויות */
const ROOM_KEYS_BY_DIGIT: [string, RoomKey][] = [["1", "ROOM1"], ["2", "ROOM2"], ["3", "ROOM3"], ["4", "ROOM4"], ["5", "ROOM1_2"], ["6", "WORKSHOP"]];

export const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

/** זכאות להזמנה, כמו בנתיבי האתר. מחזיר את הנוסח לטלפון, או null */
async function eligibilityProblem(s: Session): Promise<string | null> {
  const user = await currentUser(s);
  if (user.status !== "APPROVED") return renderMessage("NOT_APPROVED", "ivr");
  if (mustVerifyEmail(user) || user.mustChangePassword || bookingBlockBody(user)) return "יש להשלים פרטים באתר, או לפנות לשירות 9";
  return null;
}

async function balanceMinutes(s: Session) {
  const now = new Date();
  const sum = async (workshop: boolean) =>
    (await loadUsableBalances(prisma, s.userId, now, workshop)).reduce((n, b) => n + b.minutesRemaining, 0);
  return { regular: await sum(false), workshop: await sum(true) };
}

/** קליניקות פנויות שהלקוח יכול להזמין. זורק BookingError כשהשעה מחוץ לפעילות או עברה */
async function freeRooms(s: Session, start: Date): Promise<RoomKey[]> {
  const end = new Date(start.getTime() + HOUR);
  validateTimeRange(start, end, "WEB");
  await assertBookable(start, end, "IVR", s.userId);
  await ensureRooms();
  const [rooms, taken] = await Promise.all([
    prisma.room.findMany({ where: { active: true }, select: { key: true } }),
    prisma.appointment.findMany({
      where: { ...blockingAppointmentWhere(new Date()), startTime: { lt: end }, endTime: { gt: start } },
      select: { room: { select: { key: true } } },
    }),
  ]);
  const busy = new Set(taken.map((a) => a.room.key));
  const active = new Set(rooms.map((r) => r.key));
  const balances = s.payments.cashBooking ? null : await balanceMinutes(s);
  return ROOM_KEYS_BY_DIGIT.map(([, key]) => key).filter(
    (key) =>
      active.has(key) &&
      !CONFLICTING_ROOM_KEYS[key].some((other) => busy.has(other)) &&
      (!balances || balances[isWorkshopRoom(key) ? "workshop" : "regular"] >= balanceMinutesFor(key, 60)),
  );
}

async function freeRoomsOrNone(s: Session, start: Date): Promise<RoomKey[]> {
  try {
    return await freeRooms(s, start);
  } catch (err) {
    if (err instanceof BookingError) return [];
    throw err;
  }
}

/** עד 3 שעות חלופיות: קודם באותו יום לפי קרבה, ואם חסר עד 7 ימים קדימה */
async function alternatives(s: Session, iso: string, hour: number): Promise<Date[]> {
  const found: Date[] = [];
  for (let offset = 0; offset <= 7 && found.length < 3; offset++) {
    const day = addDays(iso, offset);
    if ((await loadDay(day)).closed) continue;
    const hours = [...Array(24).keys()]
      .filter((h) => offset > 0 || h !== hour)
      .sort((a, b) => Math.abs(a - hour) - Math.abs(b - hour) || a - b);
    for (const h of hours) {
      const start = jerusalemWallInstant(day, h * 60);
      if (start.getTime() <= Date.now()) continue;
      if ((await freeRoomsOrNone(s, start)).length) found.push(start);
      if (found.length >= 3) break;
    }
  }
  return found;
}

async function pickDate(s: Session): Promise<string> {
  const { d } = s;
  for (;;) {
    const key = await d.menu("להיום 1, למחר 2, למחרתיים 3, לתאריך אחר 4", ["1", "2", "3", "4"]);
    const today = jerusalemTodayIso();
    let iso: string;
    if (key !== "4") iso = addDays(today, Number(key) - 1);
    else {
      iso = await d.number("הקישו יום וחודש בארבע ספרות וסולמית", 4, (raw) => {
        if (raw.length !== 4) return null;
        const day = Number(raw.slice(0, 2));
        const month = Number(raw.slice(2));
        const year = Number(today.slice(0, 4));
        for (const y of [year, year + 1]) {
          const candidate = new Date(Date.UTC(y, month - 1, day));
          if (candidate.getUTCMonth() !== month - 1 || candidate.getUTCDate() !== day) continue;
          const value = candidate.toISOString().slice(0, 10);
          if (value >= today) return value;
        }
        return null;
      });
    }
    const noon = jerusalemWallInstant(iso, 12 * 60);
    const closed = closedDayViolation(noon, new Date(noon.getTime() + HOUR));
    if (closed) d.say(renderMessage(closed, "ivr"));
    else if ((await loadDay(iso)).closed) d.say(renderMessage(msg("DAY_CLOSED"), "ivr"));
    else return iso;
  }
}

type Slot = { start: Date; rooms: RoomKey[] };

/** שעה ופנויות. null = המתקשר ביקש יום אחר */
async function pickSlot(s: Session, iso: string): Promise<Slot | null> {
  const { d } = s;
  const hour = await d.number("הקישו את שעת ההתחלה וסולמית", 2, (raw) => (Number(raw) <= 23 ? Number(raw) : null));
  let start = jerusalemWallInstant(iso, hour * 60);
  for (;;) {
    let rooms: RoomKey[] = [];
    try {
      rooms = await freeRooms(s, start);
    } catch (err) {
      if (!(err instanceof BookingError)) throw err;
      d.say(err.ivrMessage());
    }
    if (rooms.length) return { start, rooms };

    const options = await alternatives(s, iso, hour);
    if (!options.length) {
      await d.menu("לא נמצאה שעה פנויה בשבוע הקרוב, לתאריך אחר 4", ["4"]);
      return null;
    }
    const spoken = options.map((at, i) => {
      const sameDay = jerusalemParts(at).date === iso;
      return `ל${sameDay ? `שעה ${say.clock(at)}` : say.when(at)} ${i + 1}`;
    });
    const key = await d.menu(
      `אין קליניקה פנויה בשעה ${say.clock(start)}, ${spoken.join(", ")}, ליום אחר 4`,
      [...options.map((_, i) => String(i + 1)), "4"],
    );
    if (key === "4") return null;
    start = options[Number(key) - 1];
  }
}

async function pickRoom(s: Session, slot: Slot): Promise<RoomKey> {
  const { d } = s;
  for (;;) {
    const mode = await d.menu("לבחירה אוטומטית 1, לבחירת קליניקה 2", ["1", "2"]);
    if (mode === "1") {
      const room = await findAutoClinic({ userId: s.userId, startTime: slot.start, endTime: new Date(slot.start.getTime() + HOUR) });
      if (room && slot.rooms.includes(room)) {
        d.say(`נמצאה ${roomName(room)}`);
        return room;
      }
      d.say("אין קפסולה פנויה, לבחירת קליניקה 2");
      continue;
    }
    const offered = ROOM_KEYS_BY_DIGIT.filter(([, key]) => slot.rooms.includes(key));
    const digit = await d.menu(offered.map(([n, key]) => `ל${roomName(key)} הקישו ${n}`).join(", "), offered.map(([n]) => n));
    return offered.find(([n]) => n === digit)![1];
  }
}

/** סיכום, אישור ותשלום על החזקה קיימת. מחזיר true אם ההזמנה אושרה; false = חזרה לבחירה */
async function summarizeAndConfirm(s: Session, appointmentId: string, roomKey: RoomKey, start: Date): Promise<boolean> {
  const { d } = s;
  const provider = s.payments.provider!;
  let useBalance = true;
  for (;;) {
    const quote = await quoteHold({ appointmentId, userId: s.userId, useBalance });
    if (!quote.fullyCoveredByBalance && !s.payments.cashBooking) {
      await d.menu("אין מספיק שעות לקליניקה זו, לבחירה אחרת 1", ["1"]);
      return false;
    }
    const discount = quote.discountAgorot > 0 ? ", כולל הנחת התנסות" : "";
    let payment: string;
    let allCashOption = false;
    if (quote.fullyCoveredByBalance) {
      const balances = await balanceMinutes(s);
      const left = balances[isWorkshopRoom(roomKey) ? "workshop" : "regular"] - quote.packageMinutes;
      allCashOption = s.payments.cashBooking;
      payment = `ינוכו ${say.duration(quote.packageMinutes)} מהיתרה, יישארו ${say.duration(left)}${allCashOption ? ", לתשלום בכסף במקום זאת 5" : ""}`;
    } else if (quote.packageMinutes > 0) {
      allCashOption = true;
      payment = `${say.duration(quote.packageMinutes)} מהיתרה ועוד ${say.money(quote.cashAgorot)} לתשלום${discount}, לתשלום הכל בכסף 5`;
    } else {
      payment = `לתשלום ${say.money(quote.cashAgorot)}${discount}`;
    }
    const cancellation = isAutoRefundEligible({ startTime: start, now: new Date() })
      ? "ביטול בפחות מ24 שעות, ללא החזר"
      : "שימו לב, ההזמנה בתוך 24 שעות, וביטולה לא יזכה בהחזר";
    const end = new Date(start.getTime() + HOUR);
    const key = await d.menu(
      `${roomName(roomKey)}, ${say.dayAndDate(start)}, משעה ${say.clock(start)} עד ${say.clock(end)}, ${payment}, ${cancellation}, ההזמנה לפי התקנון ומדיניות הביטולים, לאישור 1, למדיניות 2, לשינוי 3, לביטול 4`,
      allCashOption ? ["1", "2", "3", "4", "5"] : ["1", "2", "3", "4"],
    );
    if (key === "2") {
      await playExcerpt(d, "booking");
      continue;
    }
    if (key === "3") return false;
    if (key === "4") {
      d.say("לא בוצעה הזמנה");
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
      return true;
    }
    const started = await startBookingPayment({ appointmentId, userId: s.userId, provider, useBalance });
    if (!(await simulatePayment(s, started.providerPaymentId, started.amountAgorot))) {
      d.say("לא בוצעה הזמנה");
      throw new Nav("main");
    }
    const { outcome } = await committing(finalizeBookingPayment({ paymentId: started.paymentId, provider }));
    if (outcome === "CONFIRMED" || outcome === "ALREADY_CONFIRMED") {
      d.say("תשלום הבדיקה התקבל");
      return true;
    }
    d.say("התשלום לא בוצע, לא חויבתם");
    throw new Nav("main");
  }
}

/** שלוחה 1 */
export async function booking(s: Session): Promise<void> {
  const { d } = s;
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

  // תאריך, שעה, קליניקה. כוכבית חוזרת שלב אחד
  for (;;) {
    const iso = await pickDate(s);
    try {
      for (;;) {
        const slot = await pickSlot(s, iso);
        if (!slot) break;
        try {
          if (await bookSlot(s, slot)) return;
        } catch (err) {
          if (!(err instanceof Nav) || err.to !== "back") throw err;
        }
      }
    } catch (err) {
      if (!(err instanceof Nav) || err.to !== "back") throw err;
    }
  }
}

/** בחירת קליניקה, החזקה ואישור. true = סיימנו עם שלוחה 1 */
async function bookSlot(s: Session, slot: Slot): Promise<boolean> {
  const { d } = s;
  const roomKey = await pickRoom(s, slot);
  let holdId: string | undefined;
  let confirmed = false;
  try {
    const hold = await holdRoom({
      userId: s.userId,
      roomKey,
      startTime: slot.start,
      endTime: new Date(slot.start.getTime() + HOUR),
      source: "IVR",
    });
    holdId = hold.id;
    confirmed = await summarizeAndConfirm(s, hold.id, roomKey, slot.start);
  } finally {
    // כל יציאה בלי אישור (כולל ניתוק) משחררת את ההחזקה
    if (holdId && !confirmed) await releaseHold(s, holdId);
  }
  if (!confirmed) return false;

  const summary = `ההזמנה אושרה, ${roomName(roomKey)}, ${say.when(slot.start)}`;
  for (;;) {
    const key = await d.menu(`${summary}, לשמיעה חוזרת 1, להזמנה נוספת 2, לתפריט 0`, ["1", "2"]);
    if (key === "2") {
      await booking(s);
      return true;
    }
  }
}
