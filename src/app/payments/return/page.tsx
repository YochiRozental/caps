import { PaymentReturn } from "@/components/payments/payment-return";

/** דף החזרה הכללי (קישורים שנוצרו לפני שכתובת החזרה כללה את מזהה הרכישה, ומסלול ה-iframe). ראו PaymentReturn */
export default function PaymentReturnPage() {
  return <PaymentReturn paymentId={null} />;
}
