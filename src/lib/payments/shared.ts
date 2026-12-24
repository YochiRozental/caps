import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import type { PaymentProvider } from "@/lib/payments/provider";
import { renderMessage, type MessageCode, type MessageRef } from "@/lib/booking-messages";

/** עזרים משותפים לשירותי התשלום (הזמנות, חבילות, יתרות) */

export type Tx = Prisma.TransactionClient;

export type FlowErrorCode =
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "EXPIRED"
  | "INVALID"
  | "CONFLICT"
  | "INSUFFICIENT_BALANCE"
  /** חלוקת התשלום (סכום/דקות) השתנתה מאז שהוצגה ללקוח ואושרה */
  | "PLAN_CHANGED"
  /** כשל בספק התשלום (לא ידוע אם בוצע חיוב) */
  | "PROVIDER_ERROR"
  /** ללקוח כבר יש רכישת כרטיסייה פתוחה (מסוג אחר): ממשיכים אותה או מתחילים מחדש במפורש */
  | "PURCHASE_OPEN"
  /** מצב קישור התשלום של הרכישה אינו ידוע (הבקשה ל-Make נשלחה ללא תשובה): נדרש בירור מנהל */
  | "LINK_UNKNOWN";

export class PaymentFlowError extends Error {
  /** קוד ההודעה היציב בקטלוג המרכזי (booking-messages), כשההודעה באה ממנו */
  readonly reason?: MessageCode;
  constructor(
    message: string | MessageRef,
    readonly code: FlowErrorCode
  ) {
    super(typeof message === "string" ? message : renderMessage(message));
    this.name = "PaymentFlowError";
    if (typeof message !== "string") this.reason = message.code;
  }
}

export function environmentOf(provider: PaymentProvider) {
  return provider.environment === "live" ? ("LIVE" as const) : ("SANDBOX" as const);
}

export function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && (err as { code?: string }).code === "P2002";
}

/** יומן ביקורת. לעולם לא כולל סודות/טוקנים/פרטי כרטיס; כשל ברישום לא מפיל את הפעולה */
export async function audit(paymentId: string, action: string, outcome: "ok" | "error", errorCode?: string, detail?: string) {
  try {
    await prisma.paymentAttempt.create({ data: { paymentId, action, outcome, errorCode, detail } });
  } catch (err) {
    console.error("[payments] audit write failed", err instanceof Error ? err.message : "unknown");
  }
}

/*
 * סדר נעילות עקבי בכל טרנזקציה (מונע deadlock):
 *   1) advisory lock של אזור החדר (lockRoomZone ב-booking.ts)   2) שורת ההזמנה   3) שורת התשלום   4) יתרות הלקוח
 * שורת הלקוח (lockUserRow) לעולם אינה ננעלת לפני שורת תשלום קיימת: יצירת רשומה עם userId נועלת אותה ממילא.
 * טרנזקציה לוקחת רק תת-קבוצה של הרשימה, תמיד באותו סדר יחסי.
 */

export async function lockAppointmentRow(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "Appointment" WHERE id = ${id} FOR UPDATE`;
}

export async function lockPaymentRow(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "Payment" WHERE id = ${id} FOR UPDATE`;
}

/** נועל את כל החבילות והזיכויים של הלקוח (חבילות קודם, שניהם בסדר פקיעה ואז מזהה) */
export async function lockUserBalances(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT id FROM "HoursPackage" WHERE "userId" = ${userId} ORDER BY "expiresAt", id FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "Credit" WHERE "userId" = ${userId} ORDER BY "expiresAt", id FOR UPDATE`;
}

/** נועל את שורת המשתמש עצמה. משמש להכרעה אטומית על הטבת ההזמנה הראשונה (מניעת ניצול כפול בהזמנות מקבילות) */
export async function lockUserRow(tx: Tx, userId: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
}
