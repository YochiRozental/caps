import { notFound, redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { parseReturnPaymentId } from "@/lib/payments/embedded-checkout";
import { Checkout } from "@/components/payments/checkout";
import { getFlowProvider } from "@/lib/payments/flow";

/** מסך השלמת תשלום להחזקה. קיים רק כשזרימת התשלום פעילה (סביבת פיתוח); אחרת 404. ההתחברות נאכפת ב-middleware */
// השער נקרא ממשתני סביבה בזמן ריצה: אסור להכין את העמוד מראש בזמן build
export const dynamic = "force-dynamic";

export default async function CheckoutPage({ params }: { params: Promise<{ id: string }> }) {
  if (!getFlowProvider()) notFound();
  const { id: raw } = await params;
  // Grow מוסיף לסוף כתובת ההחזרה "&response=success&..." (כמו בכרטיסיות): קוראים רק את המזהה התקין
  const id = parseReturnPaymentId(raw);
  if (!id) notFound();
  // החזרה מ-Grow אחרי תשלום שמנהל ביצע עבור לקוח: חוזרים להזמנה בממשק הניהול ולא לדף הלקוח (שמציג "לא נמצאה").
  // רק מנהל (התפקיד נבדק מול המסד) והזמנה שנוצרה על ידי מנהל; לכל מקרה אחר הדף נשאר כפי שהיה
  const session = await auth();
  if (session?.user?.id) {
    const [user, appt] = await Promise.all([
      prisma.user.findUnique({ where: { id: session.user.id }, select: { role: true } }),
      prisma.appointment.findUnique({ where: { id }, select: { source: true } }),
    ]);
    if (user?.role === "ADMIN" && appt?.source === "ADMIN") redirect(`/admin/appointments?hold=${encodeURIComponent(id)}`);
  }
  return <Checkout appointmentId={id} />;
}
