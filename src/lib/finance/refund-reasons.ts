/** סיבות החזר שנוצרות בשרת, בעברית ברורה לאדמין. החזר דרך Make אינו אוטומטי: יש לבצעו ב-Grow ולסמן באתר. טקסט חופשי (סיבה שהוקלדה ידנית) מוצג כמות שהוא */
export const REFUND_REASON_LABELS: Record<string, string> = {
  late_payment_no_confirmation: "תשלום התקבל אחרי פקיעת ההחזקה – ההזמנה לא אושרה. נדרש החזר ב-Grow",
  duplicate_payment_for_confirmed_booking: "תשלום כפול/קישור ישן להזמנה שכבר אושרה. נדרש החזר ב-Grow",
  balance_changed_during_payment: "היתרה השתנתה בזמן התשלום – ההזמנה לא אושרה. נדרש החזר ב-Grow",
  cancellation_24h_or_more: "ביטול הזמנה 24 שעות לפחות מראש. נדרש החזר ב-Grow",
  admin_approved_exception: "חריגה שאושרה על ידי מנהל. נדרש החזר ב-Grow",
  shift_cancel_approved: "ביטול משמרת שאושר. נדרש החזר ב-Grow",
};

export function refundReasonLabel(reason: string | null | undefined): string {
  if (!reason) return "";
  return REFUND_REASON_LABELS[reason] ?? reason;
}
