import { G } from "@/ivr/engine";
import type { Session } from "@/ivr/session";

/** לקוח חסום שמבקש לבטל (ח3): פנייה מתועדת. ההזמנה אינה משתנה */
export async function openBlockedCancelInquiry(s: Session, appointment: { id: string }): Promise<void> {
  void appointment;
  s.d.say(`${G.closed}, ההזמנה לא בוטלה`);
}
