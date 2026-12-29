import { prisma } from "@/lib/prisma";
import { getRuntimeProvider } from "@/lib/payments/runtime";
import { SimPaymentProvider, isTestDatabase } from "@/lib/payments/sim-provider";
import { isOnlineBookingPaymentEnabled } from "@/lib/payments/online-scope";
import type { PaymentProvider } from "@/lib/payments/provider";
import { isIvrPaymentsEnabled } from "@/ivr/payments-flag";
import type { LineConfig } from "@/ivr/config";
import { Dialog, G } from "@/ivr/engine";

export interface Line {
  d: Dialog;
  config: LineConfig;
  /** המספר המתקשר המנורמל; null = חסוי או לא תקין */
  phone: string | null;
  /** לקוח שזוהה לפי המספר המתקשר, גם בלי התחברות. לשיוך פניות בלבד, לא להרשאות */
  identifiedUserId?: string;
}

/** מתקשר מחובר (אחרי סיסמה) */
export interface Session extends Line {
  userId: string;
  sessionVersion: number;
  payments: LinePayments;
}

export interface LinePayments {
  /** ספק לפעולות בקו. null = זרימת התשלום אינה פעילה: אין הזמנה, כרטיסיות ומשמרות בקו */
  provider: PaymentProvider | null;
  /** ספק ההדמיה (בדיקות): רק איתו אפשר לשלם בכסף בטלפון */
  sim: SimPaymentProvider | null;
  /** תשלום בכסף על הזמנה בודדת */
  cashBooking: boolean;
}

export async function linePayments(config: LineConfig): Promise<LinePayments> {
  if (!isIvrPaymentsEnabled()) return { provider: null, sim: null, cashBooking: false };
  const sim = config.simulate && (await isTestDatabase(prisma)) ? new SimPaymentProvider(prisma) : null;
  return { provider: sim ?? getRuntimeProvider(), sim, cashBooking: !!sim && isOnlineBookingPaymentEnabled() };
}

/**
 * לפני כל פעולה: המשתמש נטען מחדש. נמחק, שינה סיסמה (sessionVersion) או הפך למנהל = ההתחברות הסתיימה (G8).
 */
export async function currentUser(s: Session) {
  const user = await prisma.user.findUnique({ where: { id: s.userId } });
  if (!user || user.role !== "CLIENT" || user.sessionVersion !== s.sessionVersion) s.d.end(G.sessionEnded);
  return user;
}
