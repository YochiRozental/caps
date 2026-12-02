import { PaymentReturn } from "@/components/payments/payment-return";
import { parseReturnPaymentId } from "@/lib/payments/embedded-checkout";

/** דף החזרה של רכישת ססיה (/payments/return/shift/<paymentId>). רק מפנה לעמוד הססיות; הסטטוס נקבע בשרת בלבד */
export default async function ShiftReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PaymentReturn paymentId={parseReturnPaymentId(id)} variant="shift" />;
}
