"use client";

import { todayIsoDate } from "@/lib/slots";

/** אמצעי התשלום של "יצירה ידנית עבור לקוח". אותה רשימה, אותו ניסוח ואותם שדות בכל סוג (הזמנה, כרטיסייה, משמרת, חוב) */

export type PayMethod = "balance" | "card" | "CASH" | "BANK_TRANSFER" | "DEFERRED";

export type Receipt = { paidOn: string; reference: string; confirm: boolean };
export const emptyReceipt = (): Receipt => ({ paidOn: todayIsoDate(), reference: "", confirm: false });

export const isManualPay = (m: PayMethod | null): m is "CASH" | "BANK_TRANSFER" => m === "CASH" || m === "BANK_TRANSFER";

export const receiptReady = (method: "CASH" | "BANK_TRANSFER", r: Receipt) => r.confirm && !!r.paidOn && (method === "CASH" || r.reference.trim().length >= 3);

export function MethodOption({ selected, disabled, title, description, onSelect, testId }: { selected: boolean; disabled?: boolean; title: string; description: string; onSelect: () => void; testId: string }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      data-testid={testId}
      className={`text-start rounded-2xl px-4 py-3 ring-1 transition disabled:opacity-50 disabled:cursor-not-allowed ${
        selected ? "bg-brand-50 ring-2 ring-brand-500 text-brand-800" : "bg-white ring-cream-200 hover:bg-cream-50 text-stone-700"
      }`}
    >
      <span className="block font-semibold">{title}</span>
      <span className="block text-xs text-stone-500 mt-0.5">{description}</span>
    </button>
  );
}

/** ארבעת האמצעים המשותפים (יתרת שעות קיימת רק בהזמנת חדר ומוצגת שם לפניהם) */
export function CommonMethods({ active, onSelect, cardAvailable, manualAvailable }: { active: PayMethod | null; onSelect: (m: PayMethod) => void; cardAvailable: boolean; manualAvailable: boolean }) {
  const off = "אינו פעיל בסביבה זו";
  return (
    <>
      <MethodOption testId="admin-method-card" selected={active === "card"} disabled={!cardAvailable} title="תשלום באשראי" description={cardAvailable ? "בדף התשלום המאובטח של Grow" : `תשלום באשראי ${off}`} onSelect={() => onSelect("card")} />
      <MethodOption testId="admin-method-cash" selected={active === "CASH"} disabled={!manualAvailable} title="מזומן" description={manualAvailable ? "אישור שהתשלום התקבל בפועל" : off} onSelect={() => onSelect("CASH")} />
      <MethodOption testId="admin-method-transfer" selected={active === "BANK_TRANSFER"} disabled={!manualAvailable} title="העברה בנקאית" description={manualAvailable ? "אישור שההעברה התקבלה, עם אסמכתה" : off} onSelect={() => onSelect("BANK_TRANSFER")} />
      <MethodOption testId="admin-method-deferred" selected={active === "DEFERRED"} disabled={!manualAvailable} title="תשלום דחוי" description={manualAvailable ? "הפעלה מיידית, מסומן 'טרם שולם' ונרשם חוב" : off} onSelect={() => onSelect("DEFERRED")} />
    </>
  );
}

export function ManualReceiptFields({ method, value, onChange }: { method: "CASH" | "BANK_TRANSFER"; value: Receipt; onChange: (r: Receipt) => void }) {
  return (
    <div className="space-y-3">
      <div className="grid sm:grid-cols-2 gap-3">
        <div>
          <label className="field-label" htmlFor="pay-date">מועד קבלת התשלום</label>
          <input id="pay-date" type="date" className="field" max={todayIsoDate()} value={value.paidOn} onChange={(e) => onChange({ ...value, paidOn: e.target.value })} />
        </div>
        <div>
          <label className="field-label" htmlFor="pay-ref">אסמכתה {method === "BANK_TRANSFER" ? "(חובה)" : "(רשות)"}</label>
          <input id="pay-ref" className="field" value={value.reference} onChange={(e) => onChange({ ...value, reference: e.target.value })} />
        </div>
      </div>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={value.confirm} onChange={(e) => onChange({ ...value, confirm: e.target.checked })} data-testid="pay-confirm" />
        <span>אני מאשר/ת שהתשלום {method === "CASH" ? "במזומן" : "בהעברה בנקאית"} התקבל בפועל</span>
      </label>
    </div>
  );
}
