import { Dialog, G, Nav } from "@/ivr/engine";
import { errorKind, businessMessage, UnknownOutcome } from "@/ivr/errors";
import { currentUser, type Session } from "@/ivr/session";
import { booking } from "@/ivr/flows/booking";
import { myBookings } from "@/ivr/flows/my-bookings";
import { cards } from "@/ivr/flows/cards";
import { sessions } from "@/ivr/flows/sessions";
import { payments } from "@/ivr/flows/payments";
import { account } from "@/ivr/flows/account";
import { publicExtension } from "@/ivr/flows/public";
import { releaseLeftovers } from "@/ivr/flows/leftovers";

const LABELS: Record<string, string> = {
  "1": "להזמנת קליניקה 1",
  "2": "להזמנות שלי 2",
  "3": "לכרטיסיות ויתרה 3",
  "4": "לססיות 4",
  "5": "לתשלומים ורכישות 5",
  "6": "לחשבון שלי 6",
  "7": "להסבר 7",
  "8": "למחירונים 8",
  "9": "לשירות לקוחות 9",
};

/** ממתין וחסום שומעים רק את המותר להם (ק7) */
const KEYS = {
  APPROVED: ["1", "2", "3", "4", "5", "6", "7", "8", "9"],
  PENDING: ["2", "3", "4", "5", "6", "7", "8", "9"],
  BLOCKED: ["2", "3", "5", "6", "7", "8", "9"],
} as const;

async function extension(s: Session, key: string) {
  if (key === "1") return booking(s);
  if (key === "2") return myBookings(s);
  if (key === "3") return cards(s);
  if (key === "4") return sessions(s);
  if (key === "5") return payments(s);
  if (key === "6") return account(s);
  return publicExtension(s, key);
}

/** ביצוע שלוחה עם טיפול אחיד בשגיאות. שגיאות יציאה של הספרייה (ניתוק, סיום) עוברות הלאה */
async function guarded(d: Dialog, action: () => Promise<unknown>) {
  try {
    await action();
  } catch (err) {
    if (err instanceof Nav) return;
    const message = businessMessage(err);
    if (message) d.say(message);
    else if (isLibraryExit(err)) throw err;
    else {
      console.error(`[ivr] extension failed: ${errorKind(err)}`);
      d.say(err instanceof UnknownOutcome ? G.unknown : G.fault);
    }
  }
}

export function isLibraryExit(err: unknown) {
  return ["ExitError", "HangupError", "TimeoutError", "CallError"].includes((err as { constructor?: { name?: string } })?.constructor?.name ?? "");
}

export async function mainMenu(s: Session) {
  await releaseLeftovers(s);
  const user = await currentUser(s);
  if (user.status === "PENDING") s.d.say("החשבון שלכם ממתין לאישור, תגובה עד 24 שעות");
  if (user.status === "BLOCKED") s.d.say("החשבון שלכם חסום, לבירור פנו לשירות בשלוחה 9");

  for (;;) {
    await guarded(s.d, async () => {
      const keys = KEYS[(await currentUser(s)).status];
      const key = await s.d.menu(keys.map((k) => LABELS[k]).join(", "), keys);
      await extension(s, key);
    });
  }
}
