import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { sendAdminAlertEmail } from "@/lib/notifications";

export const INQUIRY_KINDS = {
  MESSAGE: "הודעה",
  CANCEL_TRANSACTION: "בקשת ביטול עסקה",
  PASSWORD_RESET: "איפוס סיסמה",
  EXISTING_ID: "הרשמה עם זהות או טלפון קיימים",
  BLOCKED_CANCEL: "בקשת ביטול של חשבון חסום",
  REGISTRATION_NAME: "השלמת שם בהרשמה",
} as const;
export type InquiryKind = keyof typeof INQUIRY_KINDS;

/** אותה מגבלה נגד הצפה כמו בטפסים הציבוריים באתר, לפי המספר המתקשר ובמסד */
export const INQUIRY_LIMIT = { max: 5, windowMs: 10 * 60_000 };

export async function inquiryLimitReached(callerPhone: string | null): Promise<boolean> {
  const count = await prisma.lineInquiry.count({
    where: { callerPhone, kind: { not: "REGISTRATION_NAME" }, createdAt: { gt: new Date(Date.now() - INQUIRY_LIMIT.windowMs) } },
  });
  return count >= INQUIRY_LIMIT.max;
}

export const newReference = () => `L${randomBytes(4).toString("hex").toUpperCase()}`;

/**
 * שומר פנייה. השמירה במסד היא המסירה להנהלה (מוצגת בממשק הניהול); המייל הוא התראה בלבד וכשל בו אינו מבטל אותה.
 */
export async function createInquiry(input: {
  kind: InquiryKind;
  reference?: string;
  userId?: string;
  appointmentId?: string;
  callerPhone: string | null;
  callbackPhone?: string;
  detail?: string;
  recordingPath?: string;
  secondRecordingPath?: string;
  nameRecordingPath?: string;
  callId?: string;
  phoneMatchUserId?: string;
  idMatchUserId?: string;
}) {
  const inquiry = await prisma.lineInquiry.create({ data: { ...input, reference: input.reference ?? newReference() } });
  void sendAdminAlertEmail({
    subject: `פנייה מהקו: ${INQUIRY_KINDS[input.kind]} (${inquiry.reference})`,
    text: `התקבלה פנייה מהקו הטלפוני. מספר פנייה: ${inquiry.reference}. לטיפול ולהאזנה: ממשק הניהול, "פניות מהקו".`,
  }).catch(() => console.error(`[line-inquiry] alert email failed ${inquiry.reference}`));
  return inquiry;
}
