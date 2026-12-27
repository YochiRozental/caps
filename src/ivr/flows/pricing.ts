import { getRegularPricing, hourlyAgorotFor } from "@/lib/payments/pricing-db";
import { listCatalog } from "@/lib/payments/catalog-db";
import { discountFor } from "@/lib/payments/promotions";
import { listPromotions } from "@/lib/payments/promotions-db";
import { listShiftWindows } from "@/lib/shifts/windows-db";
import { isShiftsEnabled } from "@/lib/shifts/flag";
import { shiftHourlyAgorot, type ShiftWindowDef } from "@/lib/shifts/windows";
import { menuLoop, type Dialog } from "@/ivr/engine";
import * as say from "@/ivr/say";
import type { Line } from "@/ivr/session";

/** מחירון המשמרות להקראה, לשלוחות 4 ו-8: מחיר לשעה כמו בעמוד המחירון באתר */
export function sessionPriceList(windows: ShiftWindowDef[]): string {
  const lines = windows.map(
    (w) =>
      `${w.name}, משעה ${say.timeOfDay(w.startMinutes)} עד ${say.timeOfDay(w.endMinutes)}, בקפסולה ${say.money(shiftHourlyAgorot(w.monthlyPriceAgorot, w))} לשעה, בסדנאות ${say.money(shiftHourlyAgorot(w.workshopMonthlyPriceAgorot, w))} לשעה`,
  );
  return `${lines.join(", ")}, בקפסולה 1 ו2 כפול, 12 מפגשים בעסקה אחת`;
}

/** שמיעת הודעה עם חזרה לפי בקשה */
async function repeatable(d: Dialog, text: string) {
  await menuLoop(
    () => d.menu(`${text}, לשמיעה חוזרת 1, לחזרה כוכבית`, ["1"]),
    async () => {},
  );
}

async function single() {
  const p = await getRegularPricing();
  // קפסולות עם מחיר פרטני
  const own = ([1, 2, 3, 4] as const).filter((n) => p.roomHourlyAgorot?.[`ROOM${n}`] !== undefined).map((n) => `, בקפסולה ${n} ${say.money(hourlyAgorotFor(p, `ROOM${n}`))}`);
  return `שעה בקפסולה ${say.money(p.hourlyAgorot)}, בקפסולה 1 ו2 יחד ${say.money(hourlyAgorotFor(p, "ROOM1_2"))}, בחדר סדנאות ${say.money(hourlyAgorotFor(p, "WORKSHOP"))}${own.join("")}`;
}

async function cards(d: Dialog) {
  const kind = await d.menu("לקפסולות 1, לסדנאות 2", ["1", "2"]);
  const options = await listCatalog({ activeOnly: true, workshop: kind === "2" });
  if (!options.length) {
    await repeatable(d, "המחירון אינו זמין כרגע");
    return;
  }
  const lines = options.map((o) => `${o.hours} שעות, ${say.money(Math.round(o.priceAgorot / o.hours))} לשעה, סך הכל ${say.money(o.priceAgorot)}`);
  await repeatable(d, `${lines.join(", ")}${kind === "2" ? ", כרטיסיית סדנאות מנוצלת רק בחדר הסדנאות" : ""}`);
}

async function sessions(d: Dialog) {
  const windows = isShiftsEnabled() ? await listShiftWindows({ activeOnly: true }) : [];
  if (!windows.length) {
    await repeatable(d, "המחירון אינו זמין כרגע");
    return;
  }
  await repeatable(d, sessionPriceList(windows));
}

/** המבצעים הפעילים שמנהל סימן לפרסום, עם המלל שהוגדר להם (אותו תנאי פרסום כמו באתר) */
async function promotions() {
  const offers = await listPromotions({ activeOnly: true, publishedOnly: true });
  if (!offers.length) return "אין כרגע מבצעים";
  const [p, cards] = await Promise.all([getRegularPricing(), listCatalog({ activeOnly: true, workshop: false })]);
  return offers
    .map((o) => {
      const card = o.appliesToBooking ? undefined : cards.find((c) => o.cardIds.includes(c.id));
      const base = o.appliesToBooking ? p.hourlyAgorot : card?.priceAgorot;
      const item = card ? `כרטיסיית ${card.hours} שעות` : "שעה בקפסולה";
      const price = base === undefined ? "" : `${item} ${say.money(base - discountFor(o, base))} במקום ${say.money(base)}`;
      return [o.badge || o.title, o.description, price].filter(Boolean).join(", ").replaceAll("%", " אחוז");
    })
    .join(", ");
}

/** שלוחה 8 */
export async function pricing(line: Line): Promise<void> {
  const { d } = line;
  await menuLoop(
    () => d.menu("להזמנה בודדת 1, לכרטיסיות 2, למשמרות 3, להטבת התנסות 4", ["1", "2", "3", "4"]),
    async (key) => {
      if (key === "1") await repeatable(d, await single());
      else if (key === "2") await cards(d);
      else if (key === "3") await sessions(d);
      else await repeatable(d, await promotions());
    },
  );
}
