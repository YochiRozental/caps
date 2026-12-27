import { prisma } from "@/lib/prisma";
import type { RoomKey } from "@/generated/prisma/client";
import { jerusalemTodayIso, jerusalemWallInstant } from "@/lib/jerusalem-time";
import { mustVerifyEmail } from "@/lib/email-verification-policy";
import { needsAdultDeclaration } from "@/lib/profile";
import { renderMessage } from "@/lib/booking-messages";
import { getRuntimeProvider } from "@/lib/payments/runtime";
import { providerFor } from "@/lib/payments/provider-for";
import { isOnlineShiftPaymentEnabled } from "@/lib/payments/online-scope";
import { ROOM_KEYS } from "@/lib/rooms";
import { isShiftsEnabled } from "@/lib/shifts/flag";
import { listShiftWindows } from "@/lib/shifts/windows-db";
import { CHARGE_STATUS_TEXT, SHIFT_STATUS_TEXT, WEEKDAY_NAMES, suspensionText } from "@/lib/shifts/labels";
import { getMyShifts, type ShiftView } from "@/lib/shifts/views";
import { createShiftRequest } from "@/lib/shifts/lifecycle";
import {
  cancelShiftPurchase,
  finalizeShiftPayment,
  quoteShiftPurchase,
  renewalStartDate,
  startShiftPurchase,
} from "@/lib/shifts/purchase";
import { sayEntryCode } from "@/ivr/entry-code";
import { G, Nav, listPosition, menuLoop, type Option } from "@/ivr/engine";
import { committing } from "@/ivr/errors";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";
import { addDays, roomName } from "@/ivr/flows/booking";
import { simulatePayment } from "@/ivr/flows/payment-sim";
import { playExcerpt } from "@/ivr/flows/legal";
import { releaseLeftovers } from "@/ivr/flows/leftovers";
import { sessionPriceList } from "@/ivr/flows/pricing";

type Window = Awaited<ReturnType<typeof listShiftWindows>>[number];

const noon = (iso: string) => jerusalemWallInstant(iso, 12 * 60);
const day = (iso: string) => say.date(noon(iso));
const hours = (w: Window) => `משעה ${say.timeOfDay(w.startMinutes)} עד ${say.timeOfDay(w.endMinutes)}`;
const numbered = (items: readonly unknown[]) => items.map((_, i) => String(i + 1));

/** עד חצי שנה קדימה, כמו באתר */
const MAX_AHEAD_DAYS = 184;

async function pickRoom(s: Session): Promise<RoomKey> {
  const names = ROOM_KEYS.map((key) => roomName(key));
  const key = await s.d.menu(`בחרו קליניקה, ${names.map((n, i) => `ל${n} הקישו ${i + 1}`).join(", ")}`, numbered(names));
  return ROOM_KEYS[Number(key) - 1];
}

async function pickWindow(s: Session, windows: Window[]): Promise<Window> {
  const key = await s.d.menu(windows.map((w, i) => `${w.name}, ${hours(w)}: הקישו ${i + 1}`).join(", "), numbered(windows));
  return windows[Number(key) - 1];
}

/** יום וחודש בארבע ספרות: המועד הקרוב, מהיום ועד חצי שנה, ראשון עד שישי */
async function pickDate(s: Session): Promise<string> {
  const today = jerusalemTodayIso();
  return s.d.number("הקישו תאריך המפגש הראשון בארבע ספרות, יום וחודש, וסולמית", 4, (raw) => {
    if (raw.length !== 4) return null;
    const year = Number(today.slice(0, 4));
    for (const y of [year, year + 1]) {
      const iso = `${y}-${raw.slice(2)}-${raw.slice(0, 2)}`;
      const at = new Date(`${iso}T00:00:00Z`);
      if (Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== iso || iso < today) continue;
      if (iso > addDays(today, MAX_AHEAD_DAYS) || at.getUTCDay() === 6) return null;
      return iso;
    }
    return null;
  });
}

/** למה אי אפשר לרכוש בטלפון, או null אם אפשר */
async function purchaseBlock(s: Session): Promise<string | null> {
  const user = await currentUser(s);
  if (user.status !== "APPROVED") return renderMessage("NOT_APPROVED", "ivr");
  if (needsAdultDeclaration(user)) return "לפני רכישה יש להצהיר על גיל 18 בשלוחה 6";
  if (!s.payments.sim || !isOnlineShiftPaymentEnabled()) return "לקביעת משמרת פנו להנהלה בשלוחה 9";
  return null;
}

type Choice = { roomKey: RoomKey; window: Window; startDate: string; renewedFromShiftId?: string };

/** סיכום, תשלום והפעלה. מחזיר את הבחירה לתיקון כשהמועדים תפוסים */
async function purchase(s: Session, choice: Choice): Promise<"done" | "change"> {
  const { d } = s;
  const provider = s.payments.provider!;
  for (;;) {
    const quote = await quoteShiftPurchase({ userId: s.userId, roomKey: choice.roomKey, windowId: choice.window.id, startDate: choice.startDate });
    if (quote.conflicts.length) {
      d.say(`המועדים ${quote.conflicts.slice(0, 5).map((c) => day(c.date)).join(", ")} תפוסים`);
      return "change";
    }
    const postponed = quote.postponed.length ? `${quote.postponed.map((p) => `${day(p.date)} נדחה`).join(", ")}, ` : "";
    const key = await d.menu(
      `${roomName(choice.roomKey)}, ${quote.sessions} מפגשים בימי ${WEEKDAY_NAMES[noon(quote.startDate).getUTCDay()]}, ${hours(choice.window)}, מ${day(quote.startDate)} עד ${day(quote.endDate)}, ${postponed}סך הכל ${say.money(quote.totalAgorot)} כולל מעמ, ${quote.maxPayments > 1 ? `עד ${quote.maxPayments} תשלומים` : "בתשלום אחד"}, התחייבות: שינוי וביטול באישור הנהלה בלבד, היעדרות אינה מוחזרת, לאישור 1, למדיניות 2, לשמיעת המועדים 3, לביטול 4`,
      ["1", "2", "3", "4"],
    );
    if (key === "2") await playExcerpt(d, "booking");
    else if (key === "3") d.say(quote.dates.map(day).join(", "));
    else if (key === "4") {
      d.say(G.cancelled);
      return "done";
    } else {
      await currentUser(s);
      const clientKey = `ivr-${d.call.callId}-${Date.now()}`.replace(/[^A-Za-z0-9_-]/g, "").slice(-60);
      const started = await startShiftPurchase({
        userId: s.userId,
        roomKey: choice.roomKey,
        windowId: choice.window.id,
        startDate: choice.startDate,
        renewedFromShiftId: choice.renewedFromShiftId,
        clientKey,
        provider,
      });
      let settled = false;
      try {
        if (started.totalAgorot !== quote.totalAgorot) {
          d.say("המחיר השתנה");
          continue;
        }
        d.say(`המפגשים שמורים עד ${say.clock(new Date(started.holdExpiresAt))}, המשמרת תופעל רק אחרי אימות התשלום`);
        if (!(await simulatePayment(s, started.providerPaymentId!, started.totalAgorot))) {
          d.say(G.cancelled);
          return "done";
        }
        const { outcome } = await committing(finalizeShiftPayment({ paymentId: started.paymentId, provider }));
        settled = outcome === "SHIFT_ACTIVATED" || outcome === "ALREADY_ACTIVATED" || outcome === "PAYMENT_REVIEW";
        if (outcome === "PAYMENT_REVIEW") d.say(G.unknown);
        else if (settled) {
          d.say(`תשלום הבדיקה התקבל, המשמרת הופעלה, המפגש הראשון ב${day(quote.dates[0])}`);
          await sayEntryCode(d);
        } else d.say("התשלום לא בוצע, לא חויבתם");
        return "done";
      } finally {
        // ביטול, כשל או ניתוק לפני תשלום: המפגשים משתחררים מיד
        if (!settled) await releaseLeftovers(s);
      }
    }
  }
}

async function newSession(s: Session) {
  const blocked = await purchaseBlock(s);
  if (blocked) {
    s.d.say(blocked);
    return;
  }
  const windows = await listShiftWindows({ activeOnly: true });
  if (!windows.length) {
    s.d.say(G.closed);
    return;
  }
  const choice: Choice = { roomKey: await pickRoom(s), window: await pickWindow(s, windows), startDate: await pickDate(s) };
  for (;;) {
    if ((await purchase(s, choice)) === "done") return;
    const key = await s.d.menu("לשינוי משמרת 1, תאריך 2, קליניקה 3", ["1", "2", "3"]);
    if (key === "1") choice.window = await pickWindow(s, windows);
    else if (key === "2") choice.startDate = await pickDate(s);
    else choice.roomKey = await pickRoom(s);
  }
}

async function renew(s: Session, shift: ShiftView) {
  const blocked = await purchaseBlock(s);
  if (blocked) {
    s.d.say(blocked);
    return;
  }
  const window = (await listShiftWindows({ activeOnly: true })).find((w) => w.id === shift.windowId);
  if (!window) {
    s.d.say("המשמרת אינה פעילה עוד, לשירות 9");
    return;
  }
  const choice = { roomKey: shift.room.key as RoomKey, window, startDate: renewalStartDate(shift), renewedFromShiftId: shift.id };
  if ((await purchase(s, choice)) === "change") s.d.say("לחידוש במועד אחר פנו להנהלה בשלוחה 9");
}

const REQUEST_NOTICE = "זו בקשה להנהלה, היא אינה משנה דבר ואינה מחזירה כסף, המשמרת והתשלום נשארים עד להחלטה";

async function submit(s: Session, shift: ShiftView, kind: "CHANGE" | "CANCEL", proposed?: { roomKey?: RoomKey; weekday?: number; windowId?: string }) {
  if ((await s.d.menu(`${REQUEST_NOTICE}, לשליחה 1, לחזרה 2`, ["1", "2"])) !== "1") return;
  await currentUser(s);
  await createShiftRequest({ userId: s.userId, shiftId: shift.id, kind, proposed });
  s.d.say(`הבקשה נרשמה ב${say.when(new Date())}`);
}

async function changeRequest(s: Session, shift: ShiftView) {
  const windows = await listShiftWindows({ activeOnly: true });
  const proposed: { roomKey?: RoomKey; weekday?: number; windowId?: string } = {};
  for (;;) {
    const [room, weekdayLabel, slot, send, back] = "לשינוי קליניקה 1, יום 2, משמרת 3, לשליחת הבקשה 4, לחזרה כוכבית".split(", ");
    // אין משמרות פעילות: אין ממה לבחור, והאפשרות אינה מוצעת
    const key = await s.d.choose("", [["1", room], ["2", weekdayLabel], windows.length > 0 && ["3", slot], ["4", send]], back);
    if (key === "1") {
      proposed.roomKey = await pickRoom(s);
      s.d.say(`נבחר ${roomName(proposed.roomKey)}`);
    } else if (key === "2") {
      const weekday = await s.d.menu("לראשון 1, לשני 2, לשלישי 3, לרביעי 4, לחמישי 5, לשישי 6", ["1", "2", "3", "4", "5", "6"]);
      proposed.weekday = Number(weekday) - 1;
      s.d.say(`נבחר יום ${WEEKDAY_NAMES[proposed.weekday]}`);
    } else if (key === "3") {
      const window = await pickWindow(s, windows);
      proposed.windowId = window.id;
      s.d.say(`נבחר ${window.name}`);
    } else if (!Object.keys(proposed).length) s.d.say("לא נבחר שינוי");
    else return submit(s, shift, "CHANGE", proposed);
  }
}

function paymentsText(shift: ShiftView) {
  if (shift.onlinePurchase) return "שולמה בעסקה אחת";
  const lines = shift.charges.map(
    (c) => `${c.dueDate ? day(c.dueDate) : ""}, ${say.money(c.amountAgorot)}, ${CHARGE_STATUS_TEXT[c.status]?.label ?? ""}`,
  );
  return lines.length ? lines.join(", ") : "אין תשלומים רשומים";
}

async function describe(shift: ShiftView) {
  const window = (await listShiftWindows()).find((w) => w.id === shift.windowId);
  const next = shift.upcoming.find((o) => Date.parse(o.startTime) > Date.now());
  const request = shift.requests[0];
  return [
    `${roomName(shift.room.key as RoomKey)}, ימי ${WEEKDAY_NAMES[shift.weekday]}${window ? `, ${window.name}, ${hours(window)}` : ""}`,
    `מ${day(shift.startDate)} עד ${day(shift.endDate)}`,
    SHIFT_STATUS_TEXT[shift.status]?.label ?? "",
    next ? `המפגש הבא ${day(next.date)}` : "",
    shift.sessions ? shift.sessions.remaining === 1 ? "נותר מפגש אחד" : `נותרו ${shift.sessions.remaining} מפגשים` : "",
    shift.status === "SUSPENDED" ? `המשמרת מושעית: ${suspensionText(shift.suspensionReason)}` : "",
    shift.makeupMinutesRemaining ? `מגיעות לכם ${say.duration(shift.makeupMinutesRemaining)} חלופיות` : "",
    request ? `בקשה ${{ PENDING: "ממתינה", APPROVED: "אושרה", REJECTED: "נדחתה" }[request.status]}` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

async function mine(s: Session) {
  let index = 0;
  await menuLoop(
    async () => {
      const list = (await getMyShifts({ userId: s.userId })).shifts.filter((x) => x.status !== "CANCELLED" && x.status !== "PENDING");
      if (!list.length) {
        s.d.say("אין לכם משמרות");
        throw new Nav("back");
      }
      index = Math.min(index, list.length - 1);
      const { next, previous } = listPosition(index, list.length);
      const shift = list[index];
      const open = (shift.status === "ACTIVE" || shift.status === "SUSPENDED") && !shift.openRequest;
      const options: Option<"1" | "2" | "3" | "4" | "5" | "6">[] = [
        next && ["1", "לבאה 1"],
        // 2 תפוס לתשלומים, ולכן הקודמת ב-6
        previous && ["6", "לקודמת 6"],
        ["2", "לתשלומים 2"],
        !(await purchaseBlock(s)) && ["3", "לחידוש 3"],
        open && ["4", "לבקשת שינוי 4"],
        open && ["5", "לבקשת ביטול 5"],
      ];
      const key = await s.d.choose(await describe(shift), options);
      return { key, shift };
    },
    async ({ key, shift }) => {
      if (key === "1") index++;
      else if (key === "6") index--;
      else if (key === "2") s.d.say(paymentsText(shift));
      else if (key === "3") await renew(s, shift);
      else if (key === "4") await changeRequest(s, shift);
      else await submit(s, shift, "CANCEL");
    },
  );
}

async function prices(s: Session) {
  const windows = await listShiftWindows({ activeOnly: true });
  await menuLoop(
    () => s.d.menu(`${windows.length ? sessionPriceList(windows) : "המחירון אינו זמין כרגע"}, לשמיעה חוזרת 1`, ["1"]),
    async () => {},
  );
}

/** רכישה הממתינה לתשלום (למשל מהאתר): ביטול רק אחרי שהספק אישר שלא שולמה */
export async function cancelPendingShift(s: Session, shiftId: string, providerName: string) {
  try {
    const fallback = s.payments.sim && providerName === s.payments.sim.name ? s.payments.sim : getRuntimeProvider();
    if (!fallback) throw new Error("no provider");
    const provider = await providerFor(prisma, providerName, fallback);
    const result = await cancelShiftPurchase({ userId: s.userId, shiftId, provider });
    s.d.say(result.cancelled ? "ביטול הרכישה הממתינה בוצע" : "הרכישה כבר שולמה");
  } catch {
    s.d.say("לא הצלחנו לוודא שלא שולמה, אל תשלמו שוב, פנו לשירות");
  }
}

/** שלוחה 4 */
export async function sessions(s: Session): Promise<void> {
  const { d } = s;
  if (!isShiftsEnabled() || !s.payments.provider) {
    d.say(G.closed);
    return;
  }
  const user = await currentUser(s);
  if (user.status === "BLOCKED" || mustVerifyEmail(user) || user.mustChangePassword) {
    d.say(G.forbidden);
    return;
  }

  const open = await prisma.shift.findFirst({
    where: { userId: s.userId, status: "PENDING", holdExpiresAt: { gt: new Date() }, purchasePayment: { status: "PENDING" } },
    include: { purchasePayment: { select: { provider: true } } },
  });
  if (open) {
    const key = await d.menu("יש רכישה הממתינה לתשלום, להמשך 1, לביטולה 2", ["1", "2"]);
    if (key === "2") await cancelPendingShift(s, open.id, open.purchasePayment!.provider);
  }

  await menuLoop(
    () => d.menu("למשמרות שלכם 1, למשמרות ומחירים 2, למשמרת חדשה 3", ["1", "2", "3"]),
    async (key) => {
      if (key === "1") await mine(s);
      else if (key === "2") await prices(s);
      else await newSession(s);
    },
  );
}
