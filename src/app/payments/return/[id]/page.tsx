import { PaymentReturn } from "@/components/payments/payment-return";
import { parseReturnPaymentId } from "@/lib/payments/embedded-checkout";

/**
 * דף החזרה של רכישה מסוימת (/payments/return/<paymentId>), שאליו Grow מחזיר אחרי התשלום. המזהה נקרא בסלחנות
 * (Grow מדביק לסוף הכתובת "&response=success&..."), ומשמש רק להפניה לעמוד הרכישה. שום דבר לא מאושר כאן.
 */
export default async function PaymentReturnForPurchasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PaymentReturn paymentId={parseReturnPaymentId(id)} />;
}
