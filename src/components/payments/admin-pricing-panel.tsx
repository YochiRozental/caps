"use client";

import { Icon } from "@/components/ui";
import { InfoRow } from "@/components/payments/bits";
import { shekel } from "@/lib/payments/client";
import {
  AdminPricingError,
  computeAdminPrice,
  QUICK_DISCOUNT_PERCENTS,
  type AdminPriceResult,
  type AdminPricingInput,
} from "@/lib/payments/admin-pricing";

/**
 * אפשרויות תמחור למנהל להזמנה ידנית הספציפית בלבד (מחיר רגיל, מחיר סופי ידני, הנחה באחוזים). התצוגה מתעדכנת מיד
 * מאותו חישוב טהור שהשרת מריץ (admin-pricing.ts); השרת מחשב ומאמת מחדש את הסכום בכל פתיחת תשלום, ואינו סומך על הדפדפן.
 */

export type PricingState = {
  mode: "REGULAR" | "MANUAL" | "PERCENT";
  /** מחיר סופי בשקלים, כפי שהוקלד */
  manualText: string;
  /** אחוז הנחה, כפי שהוקלד (גם כשנבחר כפתור מהיר) */
  percentText: string;
};

export const REGULAR_PRICING: PricingState = { mode: "REGULAR", manualText: "", percentText: "" };

const DECIMAL = /^\d+(\.\d{1,2})?$/;

export interface ResolvedPricing {
  input: AdminPricingInput;
  /** null = מחיר רגיל, או קלט שאינו תקין (ראו error) */
  result: AdminPriceResult | null;
  error: string | null;
  /** האם ניתן להמשיך לתשלום עם המצב הנוכחי */
  valid: boolean;
}

/** ממיר את מצב הטופס לקלט תמחור ולתוצאה מחושבת. קלט חסר/שגוי מחזיר שגיאה ברורה ולא מחיר */
export function resolvePricing(listAgorot: number, state: PricingState): ResolvedPricing {
  if (state.mode === "REGULAR") return { input: { mode: "REGULAR" }, result: null, error: null, valid: true };
  const text = (state.mode === "MANUAL" ? state.manualText : state.percentText).trim().replace(",", ".");
  if (!text) {
    return {
      input: { mode: "REGULAR" },
      result: null,
      error: state.mode === "MANUAL" ? "יש להזין מחיר סופי" : "יש לבחור או להזין אחוז הנחה",
      valid: false,
    };
  }
  if (!DECIMAL.test(text)) {
    return { input: { mode: "REGULAR" }, result: null, error: "יש להזין מספר תקין (עד שתי ספרות אחרי הנקודה)", valid: false };
  }
  const input: AdminPricingInput =
    state.mode === "MANUAL" ? { mode: "MANUAL", finalAgorot: Math.round(parseFloat(text) * 100) } : { mode: "PERCENT", percent: parseFloat(text) };
  try {
    return { input, result: computeAdminPrice(listAgorot, input), error: null, valid: true };
  } catch (err) {
    if (err instanceof AdminPricingError) return { input, result: null, error: err.message, valid: false };
    throw err;
  }
}

const MODES: { mode: PricingState["mode"]; label: string }[] = [
  { mode: "REGULAR", label: "מחיר רגיל" },
  { mode: "MANUAL", label: "מחיר סופי ידני" },
  { mode: "PERCENT", label: "הנחה באחוזים" },
];

export function AdminPricingPanel({
  listAgorot,
  state,
  onChange,
  disabled,
}: {
  /** המחיר הרגיל של ההזמנה כפי שחושב בשרת */
  listAgorot: number;
  state: PricingState;
  onChange: (next: PricingState) => void;
  disabled?: boolean;
}) {
  const resolved = resolvePricing(listAgorot, state);
  const percentValue = state.percentText.trim().replace(",", ".");

  return (
    <div className="rounded-2xl bg-cream-50 ring-1 ring-cream-200 p-4 space-y-4" data-testid="admin-pricing">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-stone-800">תמחור להזמנה זו</p>
          <p className="text-xs text-stone-500">השינוי חל על ההזמנה הנוכחית בלבד, ללא שינוי במחירון או בהטבות הלקוח.</p>
        </div>
        {state.mode !== "REGULAR" && (
          <button type="button" className="btn btn-ghost btn-sm shrink-0" disabled={disabled} onClick={() => onChange(REGULAR_PRICING)}>
            <Icon name="x" className="w-4 h-4" />
            איפוס למחיר הרגיל
          </button>
        )}
      </div>

      <div role="group" aria-label="שיטת תמחור" className="flex flex-wrap gap-2">
        {MODES.map((m) => (
          <button
            key={m.mode}
            type="button"
            aria-pressed={state.mode === m.mode}
            disabled={disabled}
            onClick={() => onChange(m.mode === "REGULAR" ? REGULAR_PRICING : { ...state, mode: m.mode })}
            className={`btn btn-sm ${state.mode === m.mode ? "btn-primary" : "btn-secondary"}`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {state.mode === "MANUAL" && (
        <div>
          <label htmlFor="admin-final-price" className="field-label">
            מחיר סופי (₪)
          </label>
          <input
            id="admin-final-price"
            type="text"
            inputMode="decimal"
            dir="ltr"
            value={state.manualText}
            disabled={disabled}
            onChange={(e) => onChange({ ...state, manualText: e.target.value })}
            placeholder={String(listAgorot / 100)}
            className="field max-w-40 text-left"
            aria-invalid={!!resolved.error}
            aria-describedby={resolved.error ? "admin-pricing-error" : undefined}
          />
        </div>
      )}

      {state.mode === "PERCENT" && (
        <div className="space-y-3">
          <div role="group" aria-label="הנחות מהירות" className="flex flex-wrap gap-2">
            {QUICK_DISCOUNT_PERCENTS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={percentValue === String(p)}
                disabled={disabled}
                onClick={() => onChange({ ...state, percentText: String(p) })}
                className={`btn btn-sm ${percentValue === String(p) ? "btn-primary" : "btn-secondary"}`}
              >
                {p}%
              </button>
            ))}
          </div>
          <div>
            <label htmlFor="admin-custom-percent" className="field-label">
              אחוז הנחה מותאם אישית (%)
            </label>
            <input
              id="admin-custom-percent"
              type="text"
              inputMode="decimal"
              dir="ltr"
              value={state.percentText}
              disabled={disabled}
              onChange={(e) => onChange({ ...state, percentText: e.target.value })}
              placeholder="לדוגמה: 12.5"
              className="field max-w-40 text-left"
              aria-invalid={!!resolved.error}
              aria-describedby={resolved.error ? "admin-pricing-error" : undefined}
            />
          </div>
        </div>
      )}

      {resolved.error && (
        <p id="admin-pricing-error" role="alert" className="text-sm font-semibold text-red-700">
          {resolved.error}
        </p>
      )}

      {resolved.result && (
        <div aria-live="polite" data-testid="admin-pricing-summary">
          <InfoRow label="מחיר מקורי">
            <span className="line-through text-stone-400 font-normal">{shekel(resolved.result.listAgorot)}</span>
          </InfoRow>
          <InfoRow label={resolved.result.discountBp ? `הנחה (${resolved.result.discountBp / 100}%)` : "הנחה"}>
            <span className="text-brand-700">−{shekel(resolved.result.discountAgorot)}</span>
          </InfoRow>
          <InfoRow label="מחיר סופי">
            <span className="text-brand-700 font-bold text-base">{shekel(resolved.result.finalAgorot)}</span>
          </InfoRow>
          <p className="text-xs text-stone-500 pt-2">תמחור ידני מחליף את הנחת ההזמנה הראשונה, ולא ינוצל ממנה דבר.</p>
        </div>
      )}
    </div>
  );
}
