import { FinanceError } from "@/lib/finance/errors";

/**
 * קבלת תשלום ידנית (מזומן / העברה בנקאית) שמנהל מאשר שהתקבל בפועל. אימות אחד לכל המקומות (הזמנה, כרטיסייה, משמרת,
 * הסדרת חוב), כדי שלא יהיו כללים שונים לאותו אישור. אינו פותח עסקה אצל אף ספק.
 */
export const MANUAL_PROVIDER = "manual";
export const MANUAL_METHODS = ["CASH", "BANK_TRANSFER"] as const;
export type ManualMethod = (typeof MANUAL_METHODS)[number];
export const isManualMethod = (v: unknown): v is ManualMethod => MANUAL_METHODS.includes(v as ManualMethod);

export interface ManualReceipt {
  method: ManualMethod;
  /** YYYY-MM-DD */
  paidOn: string;
  reference: string | null;
}

export interface ManualReceiptInput {
  method: unknown;
  paidOn?: unknown;
  reference?: unknown;
  confirmReceived: unknown;
}

export function parseManualReceipt(input: ManualReceiptInput, now: Date = new Date()): ManualReceipt {
  if (input.confirmReceived !== true) throw new FinanceError("יש לאשר במפורש שהתשלום התקבל", "INVALID");
  if (!isManualMethod(input.method)) throw new FinanceError("אמצעי תשלום לא תקין (מזומן או העברה בנקאית)", "INVALID");
  const paidOn = input.paidOn === undefined || input.paidOn === "" ? now.toISOString().slice(0, 10) : input.paidOn;
  if (typeof paidOn !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(paidOn) || Number.isNaN(Date.parse(`${paidOn}T00:00:00Z`))) throw new FinanceError("מועד קבלת התשלום לא תקין", "INVALID");
  const reference = typeof input.reference === "string" ? input.reference.trim().slice(0, 120) : "";
  if (input.method === "BANK_TRANSFER" && reference.length < 3) throw new FinanceError("בהעברה בנקאית חובה להזין אסמכתה", "INVALID");
  return { method: input.method, paidOn, reference: reference || null };
}

/** שדות Payment של תשלום ידני שהתקבל (ראו Payment.manualMethod בסכמה) */
export function manualPaymentFields(receipt: ManualReceipt, adminId: string, now: Date) {
  return {
    status: "SUCCEEDED" as const,
    provider: MANUAL_PROVIDER,
    paidAt: now,
    manualMethod: receipt.method,
    manualPaidOn: receipt.paidOn,
    manualReference: receipt.reference,
    manualRecordedById: adminId,
  };
}
