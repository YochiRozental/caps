import { renderMessage, type MessageCode, type MessageRef } from "@/lib/booking-messages";

export type ShiftErrorCode =
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "INVALID"
  | "CONFLICT"
  | "BLOCKED";

export interface ShiftConflict {
  /** YYYY-MM-DD, או ריק כשהבעיה כללית */
  date: string;
  reason: string;
}

/** שגיאת שירות משמרות. details מכיל, כשרלוונטי, רשימת התנגשויות ספציפיות לפי תאריך להצגה בממשק */
export class ShiftError extends Error {
  /** קוד ההודעה היציב בקטלוג המרכזי (booking-messages), כשההודעה באה ממנו */
  readonly reason?: MessageCode;
  constructor(
    message: string | MessageRef,
    readonly code: ShiftErrorCode,
    readonly details?: { conflicts?: ShiftConflict[]; retryAfterSeconds?: number; attemptsLeft?: number }
  ) {
    super(typeof message === "string" ? message : renderMessage(message));
    this.name = "ShiftError";
    if (typeof message !== "string") this.reason = message.code;
  }
}
