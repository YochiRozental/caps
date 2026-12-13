import { BookingError } from "@/lib/booking-error";
import { isMessageCode, renderMessage } from "@/lib/booking-messages";
import { PaymentFlowError } from "@/lib/payments/shared";

/** הנוסח הטלפוני של שגיאה עסקית משותפת. null = לא שגיאה עסקית (ניתוב, ניתוק, תקלה) */
export function businessMessage(err: unknown): string | null {
  if (err instanceof BookingError) return err.ivrMessage();
  if (err instanceof PaymentFlowError) return isMessageCode(err.reason) ? renderMessage(err.reason, "ivr") : err.message;
  return null;
}

/** סוג השגיאה בלבד: ההודעה והמחסנית עלולות להכיל פרטים אישיים */
export function errorKind(error: unknown): string {
  if (typeof error !== "object" || error === null) return "unknown";
  const e = error as { name?: unknown; code?: unknown };
  const name = typeof e.name === "string" ? e.name : "Error";
  return typeof e.code === "string" ? `${name}/${e.code}` : name;
}

/** תקלה בזמן ביצוע: לא ידוע אם הפעולה בוצעה, ולכן לא אומרים "לא בוצעה" (G5) */
export class UnknownOutcome extends Error {
  constructor(cause: unknown) {
    super("unknown outcome", { cause });
    this.name = "UnknownOutcome";
  }
}

export async function committing<T>(action: Promise<T>): Promise<T> {
  try {
    return await action;
  } catch (err) {
    if (businessMessage(err)) throw err;
    throw new UnknownOutcome(err);
  }
}
