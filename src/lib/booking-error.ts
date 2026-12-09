import { renderMessage, type MessageCode, type MessageParams, type MessageRef } from "@/lib/booking-messages";

/**
 * שגיאת הזמנה. מקבלת הפניה להודעה בקטלוג המרכזי (msg("ROOM_TAKEN")) כך שנושאת קוד יציב (code) ופרמטרים; הטקסט
 * (message) נגזר מהקטלוג. מחרוזת חופשית נתמכת רק להודעות ניהול פנימיות שמחוץ למסלולי ההזמנה והרכישה.
 */
export class BookingError extends Error {
  readonly code?: MessageCode;
  readonly params?: MessageParams;
  constructor(message: string | MessageRef) {
    super(typeof message === "string" ? message : renderMessage(message));
    this.name = "BookingError";
    if (typeof message !== "string") {
      this.code = message.code;
      this.params = message.params;
    }
  }

  /** ניסוח להקראה בטלפון (IVR). שגיאה בלי קוד מחזירה את הטקסט כפי שהוא */
  ivrMessage(): string {
    return this.code ? renderMessage({ code: this.code, params: this.params }, "ivr") : this.message;
  }
}
