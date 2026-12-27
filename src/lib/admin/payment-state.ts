/**
 * תווית מצב התשלום של רשומה במסכי הניהול (הזמנות, כרטיסיות, משמרות). לתצוגה בלבד: נגזרת מהנתונים של מנגנון התשלומים
 * הקיים (Payment, Debt, יתרות), ואינה משנה מצב ואינה מחליטה על זכאות. "תשלום דחוי" = הזמנה שאושרה עם חוב.
 */
export type Tone = "ok" | "pending" | "bad" | "neutral";
export type PaymentState = { label: string; tone: Tone };

export type BookingPaymentInput = {
  status: string;
  paymentStatus: string;
  holdExpiresAt: string | Date | null;
  paidCashAgorot: number;
  paidFromBalanceMinutes: number;
  isSession: boolean;
  debts: { status: string; settlements: { kind: string }[] }[];
  refunds: { status: string }[];
};

export function bookingPaymentState(a: BookingPaymentInput, now: number): PaymentState {
  if (a.status === "PENDING_PAYMENT") {
    return a.holdExpiresAt && new Date(a.holdExpiresAt).getTime() > now
      ? { label: "ממתינה לתשלום", tone: "pending" }
      : { label: "ההחזקה פגה, לא שולם", tone: "neutral" };
  }
  if (a.refunds.some((r) => r.status === "PENDING")) return { label: "החזר ממתין", tone: "pending" };
  if (a.debts.some((d) => d.status === "IN_REVIEW")) return { label: "חוב בבירור", tone: "pending" };
  if (a.debts.some((d) => d.status === "OPEN")) return { label: "חוב פתוח (תשלום דחוי)", tone: "bad" };
  if (a.paymentStatus === "REFUNDED" || a.refunds.some((r) => r.status === "SUCCEEDED")) return { label: "הוחזר", tone: "neutral" };
  if (a.debts.some((d) => d.status === "PAID")) return { label: "החוב שולם", tone: "ok" };
  if (a.debts.some((d) => d.status === "WAIVED")) return { label: "החוב נמחל", tone: "neutral" };
  if (a.paidCashAgorot > 0) return { label: a.paidFromBalanceMinutes > 0 ? "שולם: כסף ויתרת שעות" : "שולם", tone: "ok" };
  if (a.paidFromBalanceMinutes > 0) return { label: "שולם מיתרת שעות", tone: "ok" };
  if (a.isSession) return { label: "חלק ממשמרת", tone: "neutral" };
  if (a.paymentStatus === "PAID") return { label: "שולם", tone: "ok" };
  return { label: "ללא תשלום באתר", tone: "neutral" };
}

type DebtSummary = { status: string };

/** כרטיסייה או משמרת בתשלום דחוי: מצב החוב שנרשם עליה */
function deferredState(debt?: DebtSummary | null): PaymentState {
  if (debt?.status === "PAID") return { label: "שולם (תשלום דחוי)", tone: "ok" };
  if (debt?.status === "WAIVED") return { label: "החוב נסגר בוויתור", tone: "neutral" };
  if (debt?.status === "IN_REVIEW") return { label: "חוב בבירור", tone: "pending" };
  return { label: "טרם שולם", tone: "bad" };
}

/** כרטיסייה: אמצעי הרכישה כפי שנרשם בתשלום. refundPending = החזר שממתין לביצוע ידני */
export function packagePaymentState(source: string, refundPending: boolean, debt?: DebtSummary | null): PaymentState {
  if (refundPending) return { label: "החזר ממתין", tone: "pending" };
  if (source === "DEFERRED") return deferredState(debt);
  if (source === "MANUAL_CASH") return { label: "שולם במזומן", tone: "ok" };
  if (source === "MANUAL_BANK_TRANSFER") return { label: "שולם בהעברה בנקאית", tone: "ok" };
  if (source.startsWith("MANUAL")) return { label: "שולם ידנית", tone: "ok" };
  if (source === "TRANSFER") return { label: "התקבלה בהעברה", tone: "neutral" };
  if (source === "GIFT") return { label: "שעות במתנה", tone: "neutral" };
  return { label: "שולם באתר", tone: "ok" };
}

/** משמרת: עסקה אחת ב-Grow, או יתרות מהסדר התשלומים הקודם */
export function shiftPaymentState(s: { status: string; onlinePurchase: boolean; unpaidCharges: number; unknownCharges: number; manualMethod?: string | null; debt?: DebtSummary | null }): PaymentState {
  if (s.debt) return deferredState(s.debt);
  if (s.onlinePurchase && s.manualMethod && s.status !== "CANCELLED") return { label: s.manualMethod === "CASH" ? "שולם במזומן" : "שולם בהעברה בנקאית", tone: "ok" };
  if (s.unknownCharges > 0) return { label: "תשלום בבירור", tone: "pending" };
  if (s.unpaidCharges > 0) return { label: "יתרה פתוחה", tone: "bad" };
  if (s.status === "PENDING") return { label: "ממתינה לתשלום", tone: "pending" };
  if (s.onlinePurchase) return s.status === "CANCELLED" ? { label: "רכישה באתר (ראו פרטים)", tone: "neutral" } : { label: "שולם בעסקה אחת", tone: "ok" };
  return { label: "הסדר תשלום קודם", tone: "neutral" };
}
