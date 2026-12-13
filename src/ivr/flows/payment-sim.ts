import { money } from "@/ivr/say";
import type { Session } from "@/ivr/session";

/**
 * T1 (בדיקות בלבד): המתקשר בוחר את תוצאת עסקת הבדיקה. מחזיר false בביטול.
 * ההכרעה על מה שנרכש נשארת בפונקציות האימות הקיימות (finalize), כמו בתשלום אמיתי.
 */
export async function simulatePayment(s: Session, providerPaymentId: string, amountAgorot: number): Promise<boolean> {
  const sim = s.payments.sim;
  if (!sim) throw new Error("simulation unavailable");
  const key = await s.d.menu(
    `זו עסקת בדיקה בסך ${money(amountAgorot)}, לא יתבצע חיוב, לתשלום שמצליח הקישו 1, לתשלום שנכשל 2, לביטול 3`,
    ["1", "2", "3"],
  );
  if (key === "3") return false;
  await sim.setOutcome(providerPaymentId, key === "1" ? "SUCCEEDED" : "FAILED");
  return true;
}
