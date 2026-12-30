"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Alert, Loading, SectionTitle } from "@/components/ui";
import { RemoveRowButton } from "@/components/admin/remove-row-button";
import { api, useSingleFlight } from "@/lib/payments/client";
import { fmtDateTime } from "@/components/finance/bits";
import { validateRoomPrices, type RoomPriceInput } from "@/lib/payments/room-prices";
import { ROOM_KEYS, ROOM_LABELS } from "@/lib/rooms";

interface PricingDto {
  hourlyAgorot: number;
  workshopHourlyAgorot: number;
  updatedAt: string;
  updatedByName: string | null;
}

interface Dto {
  pricing: PricingDto;
  rooms: { id: string; roomKey: string; hourlyAgorot: number; active: boolean }[];
}

/** שורת מחיר פרטני בעריכה: המחיר (בשקלים) כמחרוזת, כדי שאפשר יהיה להקליד בחופשיות לפני האימות */
interface Row {
  key: string;
  id?: string;
  roomKey: string;
  price: string;
  active: boolean;
}

type DefaultKey = "hourlyAgorot" | "workshopHourlyAgorot";

const DEFAULTS: { key: DefaultKey; label: string; hint: string }[] = [
  { key: "hourlyAgorot", label: "ברירת מחדל: קפסולה", hint: "לכל קפסולה ללא מחיר פרטני. בקפסולה 1+2 כפול" },
  /* חדר סדנאות: מחיר נפרד (ברירת מחדל כפול מהחדרים הרגילים) */
  { key: "workshopHourlyAgorot", label: "ברירת מחדל: חדר סדנאות", hint: "הזמנה חד-פעמית בחדר סדנאות" },
];

const roomName = (key: string) => (ROOM_LABELS as Record<string, string>)[key]?.replace(/\s*\(.*\)\s*$/, "") ?? key;

/** שקלים שלמים או עם שתי ספרות אחרי הנקודה בלבד (אגורות) */
const toAgorot = (value: string): number => (/^\d+(\.\d{1,2})?$/.test(value.trim()) ? Math.round(Number(value) * 100) : NaN);

const toInput = (r: Row): RoomPriceInput => ({ id: r.id, roomKey: r.roomKey, hourlyAgorot: toAgorot(r.price), active: r.active });

let newRowCounter = 0;

/**
 * מחיר שעה בודדת: ברירות המחדל ומחירים פרטניים לחדר. משפיע על הזמנות חדשות בלבד: הזמנות ותשלומים קיימים שומרים את
 * מחירם. מחירי הכרטיסיות: בניהול כרטיסיות. מחירי המשמרות: בניהול משמרות.
 */
export function BookingPricingTab() {
  const [pricing, setPricing] = useState<PricingDto | null>(null);
  const [defaults, setDefaults] = useState<Record<DefaultKey, string> | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { busy, run } = useSingleFlight();

  const apply = useCallback((data: Dto) => {
    setPricing(data.pricing);
    setDefaults({ hourlyAgorot: String(data.pricing.hourlyAgorot / 100), workshopHourlyAgorot: String(data.pricing.workshopHourlyAgorot / 100) });
    setRows(data.rooms.map((r) => ({ key: r.id, id: r.id, roomKey: r.roomKey, price: String(r.hourlyAgorot / 100), active: r.active })));
  }, []);

  const load = useCallback(async () => {
    const res = await api<Dto>("/api/admin/finance/pricing");
    if (res.ok) apply(res.data as Dto);
    else setError(res.data.error ?? "שגיאה בטעינת התמחור");
  }, [apply]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת התמחור מהשרת
    void load();
  }, [load]);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!pricing || !defaults) return <Loading />;

  const update = (key: string, patch: Partial<Row>) => {
    setNotice(null);
    setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const addRow = () => setRows([...rows, { key: `new-${++newRowCounter}`, roomKey: "", price: "", active: true }]);
  const removeRow = (key: string) => {
    setNotice(null);
    setRows(rows.filter((r) => r.key !== key));
  };
  const hasNewRows = rows.some((r) => !r.id);
  const freeRooms = ROOM_KEYS.filter((key) => !rows.some((r) => r.roomKey === key));

  const parsed = { hourlyAgorot: toAgorot(defaults.hourlyAgorot), workshopHourlyAgorot: toAgorot(defaults.workshopHourlyAgorot) };
  const inputs = rows.map(toInput);
  const problem =
    DEFAULTS.some((d) => !(parsed[d.key] > 0)) ? "מחירי ברירת המחדל חייבים להיות מספר חיובי, בשקלים (עד שתי ספרות אחרי הנקודה)" : validateRoomPrices(inputs, ROOM_KEYS);

  async function save() {
    await run(async () => {
      const res = await api<Dto>("/api/admin/finance/pricing", { method: "PUT", body: { ...parsed, rooms: inputs } });
      if (res.ok) {
        apply(res.data as Dto);
        setNotice({ tone: "success", text: "המחירים נשמרו. השינוי חל על הזמנות ורכישות חדשות." });
      } else setNotice({ tone: "error", text: res.data.error ?? "לא ניתן לשמור" });
    });
  }

  const priceInput = (label: string, value: string, onChange: (v: string) => void) => (
    <input aria-label={label} inputMode="decimal" dir="ltr" className="field w-32" value={value} onChange={(e) => onChange(e.target.value)} />
  );

  return (
    <section className="space-y-4" data-testid="booking-pricing-tab">
      <SectionTitle hint="מחיר לשעה בהזמנה בודדת, כולל מע&quot;מ">תמחור</SectionTitle>
      <p className="text-sm text-stone-600">
        שינוי חל על <strong>הזמנות חדשות בלבד</strong>: הזמנות קיימות ותשלומים בתהליך אינם משתנים. לחדר ללא מחיר פרטני פעיל חל מחיר ברירת המחדל.
        מחירי הכרטיסיות נערכים ב<Link className="text-brand-700 underline" href="/admin/cards">ניהול כרטיסיות</Link>, ומחירי המשמרות ב<Link className="text-brand-700 underline" href="/admin/shifts">ניהול משמרות</Link>.
      </p>
      <p className="text-xs text-stone-500">
        ברירות המחדל עודכנו לאחרונה: {fmtDateTime(pricing.updatedAt)}
        {pricing.updatedByName && <> על ידי {pricing.updatedByName}</>}
      </p>
      <div className="card relative overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr>
              <th scope="col">פריט / חדר</th>
              <th scope="col">מחיר לשעה (₪)</th>
              <th scope="col">פעיל</th>
              {hasNewRows && (
                <th scope="col">
                  <span className="sr-only">ביטול הוספה</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {DEFAULTS.map((d) => (
              <tr key={d.key}>
                <td>
                  {d.label}
                  <span className="block text-xs text-stone-500">{d.hint}</span>
                </td>
                <td>
                  {priceInput(d.label, defaults[d.key], (v) => {
                    setNotice(null);
                    setDefaults({ ...defaults, [d.key]: v });
                  })}
                </td>
                <td>
                  <input aria-label={`${d.label} פעיל`} type="checkbox" className="w-5 h-5" checked disabled readOnly />
                </td>
                {hasNewRows && <td />}
              </tr>
            ))}
            {rows.map((r) => (
              <tr key={r.key}>
                <td>
                  {r.id ? (
                    roomName(r.roomKey)
                  ) : (
                    <select aria-label="חדר" className="field min-w-40" value={r.roomKey} onChange={(e) => update(r.key, { roomKey: e.target.value })}>
                      <option value="">בחירת חדר</option>
                      {ROOM_KEYS.filter((key) => key === r.roomKey || freeRooms.includes(key)).map((key) => (
                        <option key={key} value={key}>{roomName(key)}</option>
                      ))}
                    </select>
                  )}
                </td>
                <td>{priceInput(`מחיר לשעה ${roomName(r.roomKey)}`, r.price, (v) => update(r.key, { price: v }))}</td>
                <td>
                  <input aria-label="מחיר פרטני פעיל" type="checkbox" className="w-5 h-5" checked={r.active} onChange={(e) => update(r.key, { active: e.target.checked })} />
                </td>
                {hasNewRows && <td>{!r.id && <RemoveRowButton onClick={() => removeRow(r.key)} disabled={busy} />}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {problem && <Alert tone="error">{problem}</Alert>}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary" onClick={addRow} disabled={busy || freeRooms.length === 0}>
          הוספת פריט תמחור
        </button>
        <button type="button" className="btn btn-primary" onClick={save} disabled={busy || problem !== null}>
          {busy ? "שומר..." : "שמירה"}
        </button>
      </div>
    </section>
  );
}
