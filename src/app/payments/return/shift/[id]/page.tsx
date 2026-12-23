import { auth } from "@/auth";
import { PaymentReturn } from "@/components/payments/payment-return";
import { parseReturnPaymentId } from "@/lib/payments/embedded-checkout";

/** דף החזרה של רכישת ססיה (/payments/return/shift/<paymentId>). רק מפנה לעמוד הססיות (לקוח או מנהל); הסטטוס נקבע בשרת בלבד */
export default async function ShiftReturnPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  // מנהל שפתח את העסקה עבור לקוח חוזר לניהול הססיות. זו הפניה בלבד: הסטטוס מאומת בשרת בכל מקרה
  const session = await auth();
  return <PaymentReturn paymentId={parseReturnPaymentId(id)} variant={session?.user?.role === "ADMIN" ? "admin-shift" : "shift"} />;
}
