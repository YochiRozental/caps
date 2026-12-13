import { prisma } from "@/lib/prisma";
import { createInquiry } from "@/lib/line-inquiries";
import * as say from "@/ivr/say";
import type { Session } from "@/ivr/session";

/** לקוח חסום שמבקש לבטל (ח3): פנייה מתועדת אחת להזמנה. ההזמנה אינה משתנה */
export async function openBlockedCancelInquiry(s: Session, appointment: { id: string }): Promise<void> {
  const existing = await prisma.lineInquiry.findFirst({
    where: { appointmentId: appointment.id, kind: "BLOCKED_CANCEL", status: "OPEN" },
  });
  if (existing) {
    s.d.say("כבר קיימת פנייה להזמנה זו");
    return;
  }
  const inquiry = await createInquiry({ kind: "BLOCKED_CANCEL", userId: s.userId, appointmentId: appointment.id, callerPhone: s.phone });
  s.d.say(`הפנייה נרשמה ב${say.when(inquiry.createdAt)}, ההזמנה לא בוטלה`);
}
