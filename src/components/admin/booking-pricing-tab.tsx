"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Alert, Loading, SectionTitle } from "@/components/ui";
import { api, useSingleFlight } from "@/lib/payments/client";
import { fmtDateTime } from "@/components/finance/bits";

interface PricingDto {
  hourlyAgorot: number;
  workshopHourlyAgorot: number;
  updatedAt: string;
  updatedByName: string | null;
}

/** שקלים שלמים או עם שתי ספרות אחרי הנקודה בלבד (אגורות) */
const PRICE = /^\d+(\.\d{1,2})?$/;

function toAgorot(value: string): number | null {
  if (!PRICE.test(value.trim())) return null;
  return Math.round(Number(value) * 100);
}

type PriceKey = "hourlyAgorot" | "workshopHourlyAgorot";

interface Row {
  key: PriceKey;
  label: string;
  hint: string;
}

const ALL_ROWS: Row[] = [
  { key: "hourlyAgorot", label: "מחיר שעה בודדת", hint: "הזמנה חד-פעמית, ללא כרטיסייה" },
  /* חדר סדנאות: מחיר נפרד (ברירת מחדל כפול מהחדרים הרגילים) */
  { key: "workshopHourlyAgorot", label: "חדר סדנאות: מחיר שעה בודדת", hint: "הזמנה חד-פעמית בחדר סדנאות" },
];

const toFields = (p: PricingDto): Record<PriceKey, string> =>
  Object.fromEntries(ALL_ROWS.map((r) => [r.key, String(p[r.key] / 100)])) as Record<PriceKey, string>;

/**
 * עריכת מחיר שעה בודדת. שמירה מעדכנת את מקור האמת במסד ומשפיעה מיידית על המחירון הציבורי, רכישות חדשות והזמנות
 * חדשות. תשלומים שכבר בוצעו שומרים את המחיר שנקבע להם ואינם משתנים. מחירי הכרטיסיות: בניהול כרטיסיות.
 * מחירי הססיות: בניהול משמרות.
 */
export function BookingPricingTab() {
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const [pricing, setPricing] = useState<PricingDto | null>(null);
  const [fields, setFields] = useState<Record<PriceKey, string> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, run } = useSingleFlight();

  const load = useCallback(async () => {
    const res = await api<{ pricing: PricingDto }>("/api/admin/finance/pricing");
    if (res.ok) {
      const p = (res.data as { pricing: PricingDto }).pricing;
      setPricing(p);
      setFields(toFields(p));
    } else setError(res.data.error ?? "שגיאה בטעינת התמחור");
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת התמחור מהשרת
    load();
  }, [load]);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!pricing || !fields) return <Loading />;

  const parsed = Object.fromEntries(ALL_ROWS.map((r) => [r.key, fields[r.key] === "" ? null : toAgorot(fields[r.key])])) as Record<PriceKey, number | null>;
  const problem = ALL_ROWS.find((r) => parsed[r.key] === null || (parsed[r.key] as number) <= 0) ? "כל המחירים חייבים להיות מספר חיובי, בשקלים (עד שתי ספרות אחרי הנקודה)" : null;

  async function save() {
    await run(async () => {
      const res = await api<{ pricing: PricingDto }>("/api/admin/finance/pricing", { method: "PUT", body: parsed });
      if (res.ok) {
        const p = (res.data as { pricing: PricingDto }).pricing;
        setPricing(p);
        setFields(toFields(p));
        setNotice({ tone: "success", text: "המחירים נשמרו. השינוי חל מיידית על המחירון הציבורי ועל רכישות והזמנות חדשות." });
      } else {
        setNotice({ tone: "error", text: res.data.error ?? "לא ניתן לשמור" });
      }
    });
  }

  return (
    <section className="space-y-4" data-testid="booking-pricing-tab">
      <SectionTitle hint="תשלומים והזמנות שכבר בוצעו אינם משתנים">מחיר שעה בודדת</SectionTitle>
      <p className="text-sm text-stone-600">
        מחירי הכרטיסיות נערכים ב<Link className="text-brand-700 underline" href="/admin/cards">ניהול כרטיסיות</Link>, ומחירי הססיות ב<Link className="text-brand-700 underline" href="/admin/shifts">ניהול משמרות</Link>.
      </p>
      <p className="text-xs text-stone-500">
        עודכן לאחרונה: {fmtDateTime(pricing.updatedAt)}
        {pricing.updatedByName && <> על ידי {pricing.updatedByName}</>}
      </p>
      <div className="card overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr>
              <th scope="col">פריט</th>
              <th scope="col">מחיר (₪)</th>
            </tr>
          </thead>
          <tbody>
            {ALL_ROWS.map((r) => (
              <tr key={r.key}>
                <td>
                  {r.label}
                  <span className="block text-xs text-stone-500">{r.hint}</span>
                </td>
                <td>
                  <input
                    aria-label={r.label}
                    type="number"
                    min={0.01}
                    step={0.01}
                    inputMode="decimal"
                    dir="ltr"
                    className="field"
                    value={fields[r.key]}
                    onChange={(e) => {
                      setNotice(null);
                      setFields({ ...fields, [r.key]: e.target.value });
                    }}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problem && <Alert tone="error">{problem}</Alert>}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <button type="button" className="btn btn-primary" onClick={save} disabled={busy || problem !== null}>
        {busy ? "שומר..." : "שמירה"}
      </button>
    </section>
  );
}
