import { prisma } from "@/lib/prisma";
import { getRuntimeProvider } from "@/lib/payments/runtime";
import { providerFor } from "@/lib/payments/provider-for";
import { getPaymentHistory, type HistoryEntry } from "@/lib/payments/views";
import { finalizePackagePayment, restartPackagePurchase } from "@/lib/payments/packages";
import { finalizeShiftPayment } from "@/lib/shifts/purchase";
import { sayEntryCode } from "@/ivr/entry-code";
import { listPosition, menuLoop } from "@/ivr/engine";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";
import { simulatePayment } from "@/ivr/flows/payment-sim";
import { cards } from "@/ivr/flows/cards";
import { cancelPendingShift, sessions } from "@/ivr/flows/sessions";
import { booking } from "@/ivr/flows/booking";

const PAYMENT_STATUS: Record<string, string> = { PENDING: "ממתין", SUCCEEDED: "הצליח", FAILED: "נכשל", CANCELLED: "בוטל" };

function historyText(e: HistoryEntry): string {
  const at = say.date(new Date(e.at));
  const money = e.amountAgorot !== undefined ? say.money(e.amountAgorot) : "";
  const status = e.status ? (PAYMENT_STATUS[e.status] ?? "") : "";
  const appointment = [e.roomName, e.startTime ? say.when(new Date(e.startTime)) : ""].filter(Boolean).join(", ");
  switch (e.kind) {
    case "PACKAGE_PURCHASE":
      return `ב${at}, רכישת כרטיסיית ${e.hours ?? ""} שעות, ${money}, ${status}`;
    case "BOOKING_PAYMENT":
      return [`ב${at}, תשלום על הזמנה`, appointment, money, status].filter(Boolean).join(", ");
    case "MINUTES_USED":
      return [`ב${at}, ניצול ${say.duration(e.minutes ?? 0)} מהיתרה`, appointment].filter(Boolean).join(", ");
    case "MINUTES_RESTORED":
      return e.convertedToCredit
        ? `ב${at}, ${say.duration(e.minutes ?? 0)} הומרו לזיכוי כי הכרטיסייה פגה`
        : `ב${at}, החזרת ${say.duration(e.minutes ?? 0)} ליתרה`;
    case "CREDIT_GRANTED":
      return `ב${at}, זיכוי ${say.duration(e.minutes ?? 0)}${e.expiresAt ? `, בתוקף עד ${say.date(new Date(e.expiresAt))}` : ""}`;
    case "REFUND":
      return `ב${at}, החזר כספי ${money}, ${status}`;
  }
}

const [NEXT, PREVIOUS, REPEAT] = "לבאה 1, לקודמת 2, לשמיעה חוזרת 3".split(", ");

async function history(s: Session) {
  await currentUser(s);
  const entries = await getPaymentHistory(s.userId);
  if (!entries.length) {
    s.d.say("אין עדיין תנועות");
    return;
  }
  let index = 0;
  await menuLoop(
    () => {
      const { next, previous } = listPosition(index, entries.length);
      return s.d.choose(historyText(entries[index]), [next && ["1", NEXT], previous && ["2", PREVIOUS], ["3", REPEAT]]);
    },
    async (key) => {
      if (key === "1") index++;
      else if (key === "2") index--;
    },
  );
}

/** רכישה שממתינה לתשלום. השלמה רק לרכישה שנפתחה בקו; אחרת ביטול (אחרי אימות שלא שולמה) והתחלה מחדש */
async function pending(s: Session): Promise<void> {
  const payment = await prisma.payment.findFirst({
    where: {
      userId: s.userId,
      status: "PENDING",
      OR: [{ purpose: "PACKAGE" }, { purpose: "SHIFT_PURCHASE", shiftPurchase: { status: "PENDING", holdExpiresAt: { gt: new Date() } } }],
    },
    orderBy: { createdAt: "desc" },
    include: { shiftPurchase: { select: { id: true } } },
  });
  if (!payment) return;
  const user = await currentUser(s);
  const item = payment.purpose === "PACKAGE" ? `כרטיסיית ${payment.packageHours} שעות` : "משמרת";
  const sim = s.payments.sim;
  const canComplete = user.status === "APPROVED" && sim?.name === payment.provider && payment.idempotencyKey.includes(":ivr-") && !!payment.providerPaymentId;
  const keys = canComplete ? (["1", "2", "3"] as const) : (["2", "3"] as const);
  const key = await s.d.menu(
    `יש רכישה שממתינה לתשלום: ${item}, ${say.money(payment.amountAgorot)}, ${canComplete ? "להשלמה 1, " : ""}לביטולה 2, להמשך 3`,
    keys,
  );
  if (key === "3") return;
  if (key === "1") {
    if (!(await simulatePayment(s, payment.providerPaymentId!, payment.amountAgorot))) return;
    const params = { paymentId: payment.id, provider: sim! };
    const { outcome } = payment.purpose === "PACKAGE" ? await finalizePackagePayment(params) : await finalizeShiftPayment(params);
    const done = outcome === "PACKAGE_ACTIVATED" || outcome === "SHIFT_ACTIVATED" || outcome === "ALREADY_ACTIVATED";
    s.d.say(done ? "תשלום הבדיקה התקבל, הרכישה הופעלה" : "התשלום לא בוצע, לא חויבתם");
    // כרטיסייה אינה מזכה בקוד כניסה
    if (done && payment.purpose === "SHIFT_PURCHASE") await sayEntryCode(s.d);
    return;
  }
  if (payment.shiftPurchase) return cancelPendingShift(s, payment.shiftPurchase.id, payment.provider);
  try {
    const fallback = sim && payment.provider === sim.name ? sim : getRuntimeProvider();
    if (!fallback) throw new Error("no provider");
    const provider = await providerFor(prisma, payment.provider, fallback);
    const result = await restartPackagePurchase({ userId: s.userId, paymentId: payment.id, provider });
    s.d.say(result.restarted ? "הרכישה בוטלה" : "הרכישה כבר שולמה והופעלה");
  } catch {
    s.d.say("לא הצלחנו לוודא את מצב התשלום, אל תשלמו שוב, פנו לשירות");
  }
}

/** שלוחה 5 */
export async function payments(s: Session): Promise<void> {
  const { d } = s;
  const user = await currentUser(s);
  // ממתין וחסום: צפייה בלבד
  if (user.status !== "APPROVED") return history(s);
  if (s.payments.provider) await pending(s);
  await menuLoop(
    () => d.menu("לרכישה 1, להיסטוריית התנועות 2", ["1", "2"]),
    async (key) => {
      if (key === "2") return history(s);
      const item = await d.menu("לכרטיסיית שעות 1, למשמרת 2, להזמנת קליניקה 3", ["1", "2", "3"]);
      if (item === "1") await cards(s);
      else if (item === "2") await sessions(s);
      else await booking(s);
    },
  );
}
