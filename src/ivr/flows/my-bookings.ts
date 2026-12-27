import { prisma } from "@/lib/prisma";
import { cancelAppointment } from "@/lib/booking";
import { cancelBooking, type CancelResult } from "@/lib/payments/booking-payment";
import { isAutoRefundEligible } from "@/lib/payments/policy";
import { Nav, listPosition, menuLoop } from "@/ivr/engine";
import { booking, roomName } from "@/ivr/flows/booking";
import { committing } from "@/ivr/errors";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";
import { playExcerpt } from "@/ivr/flows/legal";
import { openBlockedCancelInquiry } from "@/ivr/flows/inquiry";

const DAY = 24 * 3_600_000;

const ITEM_ACTIONS = "לביטול 3, לפרטים 4, להיסטוריה 5";
const HISTORY_LIMIT = 30;

/** הודעת סוף הרשימה, לפי מספר ההזמנות שהושמעו. capped: יש עוד הזמנות ישנות שלא הושמעו */
function endOfList(count: number, capped = false): string {
  if (count === 1) return "סיימתם לשמוע את ההזמנה שלכם, להשמעה חוזרת הקישו 1, לחזרה לתפריט הקודם הקישו 0";
  if (capped) return `סיימתם לשמוע את ${count} ההזמנות האחרונות שלכם, להשמעה חוזרת הקישו 1, לחזרה לתפריט הקודם הקישו 0`;
  const all = count === 2 ? "שתי ההזמנות" : `כל ${count} ההזמנות`;
  return `סיימתם לשמוע את ${all} שלכם, להשמעה חוזרת של כל ההזמנות הקישו 1, לחזרה לתפריט הקודם הקישו 0`;
}

async function upcoming(s: Session) {
  await currentUser(s);
  return prisma.appointment.findMany({
    where: { userId: s.userId, status: "CONFIRMED", endTime: { gt: new Date() } },
    include: { room: true },
    orderBy: { startTime: "asc" },
  });
}
type Item = Awaited<ReturnType<typeof upcoming>>[number];

const describe = (a: Item) =>
  `${roomName(a.room.key)}, ${say.dayAndDate(a.startTime)}, משעה ${say.clock(a.startTime)} עד ${say.clock(a.endTime)}`;

function details(a: Item): string {
  const parts: string[] = [];
  if (a.paidFromBalanceMinutes > 0) parts.push(`${say.duration(a.paidFromBalanceMinutes)} מהכרטיסייה`);
  if (a.paidCashAgorot > 0) parts.push(say.money(a.paidCashAgorot));
  const paid = parts.length ? `שולמו ${parts.join(" ועוד ")}` : "טרם שולמה";
  const deadline = new Date(a.startTime.getTime() - DAY);
  return `${paid}, ${deadline.getTime() >= Date.now() ? `אפשר לבטל בהחזר מלא עד ${say.when(deadline)}` : "מועד הביטול בהחזר עבר"}`;
}

/** שלוחה 2 */
export async function myBookings(s: Session): Promise<void> {
  const { d } = s;
  let index = 0;
  let announced = false;
  for (;;) {
    const list = await upcoming(s);
    if (!list.length) {
      const key = await d.menu("אין הזמנות עתידיות, להזמנה 1, להיסטוריה 5, לתפריט 0", ["1", "5"]);
      if (key === "1") return booking(s);
      await history(s);
      continue;
    }
    if (!announced) {
      d.say(list.length === 1 ? "יש הזמנה קרובה אחת" : `יש ${list.length} הזמנות קרובות`);
      announced = true;
    }
    index = Math.min(Math.max(index, 0), list.length - 1);
    const item = list[index];
    const { next, previous } = listPosition(index, list.length);
    const last = !next;
    // רק אפשרויות ניווט שיש להן יעד. בהזמנה האחרונה 1 משמיע את הרשימה מחדש, ו-0 (לתפריט הראשי) מטופל במנוע
    const actions = last
      ? `${previous ? "לקודמת 2, " : ""}${ITEM_ACTIONS}, ${endOfList(list.length)}`
      : previous
        ? "לבאה 1, לקודמת 2, לביטול 3, לפרטים 4, להיסטוריה 5"
        : `לבאה 1, ${ITEM_ACTIONS}`;
    const key = await d.menu(`${describe(item)}, ${actions}`, previous ? ["1", "2", "3", "4", "5"] : ["1", "3", "4", "5"]);
    try {
      if (key === "1" && last) {
        index = 0;
        announced = false;
      } else if (key === "1") index++;
      else if (key === "2") index--;
      else if (key === "3") await cancel(s, item.id);
      else if (key === "4") d.say(details(item));
      else await history(s);
    } catch (err) {
      if (!(err instanceof Nav) || err.to !== "back") throw err;
    }
  }
}

async function history(s: Session) {
  const found = await prisma.appointment.findMany({
    where: {
      userId: s.userId,
      OR: [{ status: "CANCELLED" }, { status: "CONFIRMED", endTime: { lte: new Date() } }],
    },
    include: { room: true },
    orderBy: { startTime: "desc" },
    take: HISTORY_LIMIT + 1,
  });
  const rows = found.slice(0, HISTORY_LIMIT);
  if (!rows.length) {
    s.d.say("אין היסטוריה");
    return;
  }
  let index = 0;
  await menuLoop<"1" | "2" | "0">(
    () => {
      const a = rows[index];
      const item = `${roomName(a.room.key)}, ${say.when(a.startTime)}, ${a.status === "CANCELLED" ? "בוטלה" : "הסתיימה"}`;
      const position = listPosition(index, rows.length);
      const previous = position.previous ? (["2"] as const) : [];
      if (!position.next) {
        const back = position.previous ? "לקודמת 2, " : "";
        return s.d.menu(`${item}, ${back}${endOfList(rows.length, found.length > rows.length)}`, ["1", ...previous, "0"]);
      }
      const nav = position.previous ? "לבאה 1, לקודמת 2" : "לבאה 1";
      return s.d.menu(`${item}, ${nav}, לחזרה כוכבית`, ["1", ...previous]);
    },
    async (key) => {
      // בסוף הרשימה: 0 חוזר להזמנות שלי (התפריט הקודם), לא לתפריט הראשי
      if (key === "0") return "exit";
      if (key === "2") index--;
      else index = index === rows.length - 1 ? 0 : index + 1;
    },
  );
}

/** מה יקרה בביטול, לפי אותם כללים של cancelBooking */
function preview(a: Item, eligible: boolean): string {
  const title = `ביטול ${roomName(a.room.key)} ב${say.when(a.startTime)}`;
  if (eligible) {
    const results: string[] = [];
    if (a.paidFromBalanceMinutes > 0) {
      results.push(`${say.duration(a.paidFromBalanceMinutes)} ${a.paidFromBalanceMinutes === 60 ? "תוחזר" : "יוחזרו"} ליתרה, ואם הכרטיסייה פגה יינתן זיכוי ל30 יום`);
    }
    if (a.paidCashAgorot > 0) results.push(`יוגש החזר של ${say.money(a.paidCashAgorot)}`);
    return `${title}, ${results.join(", ") || "ללא חיוב"}, לאישור 1, להשארה 2`;
  }
  const paid = a.paidFromBalanceMinutes > 0 || a.paidCashAgorot > 0;
  const consequence = paid
    ? "לא יוחזרו שעות או כסף"
    : `הביטול עשוי לחייב${a.agreedPriceAgorot ? ` ב${say.money(a.agreedPriceAgorot)}` : ""}`;
  return `${title}, פחות מ24 שעות להזמנה, ${consequence}, לביטול בכל זאת 1, להשארה 2, למדיניות 3`;
}

function outcomeMessage(result: CancelResult): string {
  if (result.outcome === "ALREADY_CANCELLED") return "ההזמנה כבר בוטלה";
  const parts = ["ההזמנה בוטלה"];
  if (result.minutesRestored > 0) parts.push(`${say.duration(result.minutesRestored)} הוחזרו`);
  if (result.creditedMinutes > 0) parts.push(`ניתן זיכוי של ${say.duration(result.creditedMinutes)}`);
  if (result.outcome === "REFUNDED") parts.push("התשלום הוחזר, מועד הופעת הזיכוי תלוי בחברת האשראי");
  if (result.outcome === "CANCELLED_REFUND_PENDING") parts.push("החזר הכסף נרשם ויטופל");
  if (result.outcome === "CANCELLED_NO_REFUND") parts.push("בלי החזר");
  if (result.lateCancelDebtAgorot) parts.push(`נרשם חוב של ${say.money(result.lateCancelDebtAgorot)}`);
  return parts.join(", ");
}

async function cancel(s: Session, appointmentId: string) {
  const { d } = s;
  for (;;) {
    const user = await currentUser(s);
    const item = (await upcoming(s)).find((a) => a.id === appointmentId);
    if (!item) {
      d.say("ההזמנה לא נמצאה");
      return;
    }
    if ((await prisma.shiftOccurrence.count({ where: { appointmentId } })) > 0) {
      d.say("זה מפגש משמרת, ביטול מחייב אישור הנהלה, לבקשה, שלוחה 4");
      return;
    }
    if (user.status === "BLOCKED") {
      await d.menu("החשבון חסום ולא ניתן לבטל, לפתיחת פנייה להנהלה 1", ["1"]);
      await openBlockedCancelInquiry(s, item);
      return;
    }

    const eligible = isAutoRefundEligible({ startTime: item.startTime, now: new Date() });
    const key = await d.menu(preview(item, eligible), eligible ? ["1", "2"] : ["1", "2", "3"]);
    if (key === "2") return;
    if (key === "3") {
      await playExcerpt(d, "booking");
      continue;
    }
    // בינתיים עבר גבול 24 השעות: לא מבטלים בלי אישור חדש
    if (isAutoRefundEligible({ startTime: item.startTime, now: new Date() }) !== eligible) continue;
    await currentUser(s);

    if (s.payments.provider) {
      const result = await committing(cancelBooking({ appointmentId, requester: { id: s.userId, role: "CLIENT" }, provider: s.payments.provider }));
      d.say(outcomeMessage(result));
    } else {
      await cancelAppointment(appointmentId, { id: s.userId, role: "CLIENT" });
      d.say("ההזמנה בוטלה");
    }
    return;
  }
}
