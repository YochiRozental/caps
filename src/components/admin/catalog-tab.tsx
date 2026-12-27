"use client";

import { useCallback, useEffect, useState } from "react";
import { Alert, Icon, Loading, SectionTitle } from "@/components/ui";
import { api, shekel, useSingleFlight } from "@/lib/payments/client";
import { validateCatalog, MAX_CARD_NAME, type CatalogCard, type CatalogInput } from "@/lib/payments/catalog";

/** שורה בעריכה: שעות ומחיר (בשקלים) כמחרוזות, כדי שאפשר יהיה להקליד בחופשיות לפני האימות */
interface Row {
  key: string;
  id?: string;
  name: string;
  hours: string;
  price: string;
  workshop: boolean;
  active: boolean;
}

const fromCard = (c: CatalogCard): Row => ({ key: c.id, id: c.id, name: c.name, hours: String(c.hours), price: String(c.priceAgorot / 100), workshop: c.workshop, active: c.active });

const toInput = (r: Row): CatalogInput => ({
  id: r.id,
  name: r.name,
  hours: /^\d+$/.test(r.hours.trim()) ? Number(r.hours) : NaN,
  priceAgorot: /^\d+(\.\d{1,2})?$/.test(r.price.trim()) ? Math.round(Number(r.price) * 100) : NaN,
  workshop: r.workshop,
  active: r.active,
});

let newRowCounter = 0;

/** עריכת קטלוג הכרטיסיות. משפיע על רכישות חדשות בלבד */
export function CatalogTab() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  const { busy, run } = useSingleFlight();

  const load = useCallback(async () => {
    const res = await api<{ cards: CatalogCard[] }>("/api/admin/packages/catalog");
    if (res.ok) setRows((res.data as { cards: CatalogCard[] }).cards.map(fromCard));
    else setError(res.data.error ?? "שגיאה בטעינת הכרטיסיות");
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- טעינת הקטלוג מהשרת
    void load();
  }, [load]);

  if (error) return <Alert tone="error">{error}</Alert>;
  if (!rows) return <Loading />;

  const update = (key: string, patch: Partial<Row>) => {
    setNotice(null);
    setRows(rows.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };
  const addRow = () => setRows([...rows, { key: `new-${++newRowCounter}`, name: "", hours: "", price: "", workshop: false, active: true }]);

  // רק שורה שטרם נשמרה אפשר להסיר; כרטיסייה שמורה רק מושבתת
  const removeRow = (key: string) => {
    setNotice(null);
    setRows(rows.filter((r) => r.key !== key));
  };

  const inputs = rows.map(toInput);
  const problem = validateCatalog(inputs);

  async function save() {
    await run(async () => {
      const res = await api<{ cards: CatalogCard[] }>("/api/admin/packages/catalog", { method: "PUT", body: { cards: inputs } });
      if (res.ok) {
        setRows((res.data as { cards: CatalogCard[] }).cards.map(fromCard));
        setNotice({ tone: "success", text: "הכרטיסיות והמחירים נשמרו. השינוי חל על רכישות חדשות." });
      } else setNotice({ tone: "error", text: res.data.error ?? "לא ניתן לשמור" });
    });
  }

  return (
    <section className="space-y-4" data-testid="catalog-tab">
      <SectionTitle hint="מחיר כולל לכרטיסייה, כולל מע&quot;מ. תוקף שנה מיום הרכישה">כרטיסיות ומחירים</SectionTitle>
      <p className="text-sm text-stone-600">
        כרטיסייה פעילה מופיעה במחירון ובמסכי הרכישה. שינוי חל על <strong>רכישות חדשות בלבד</strong>: כרטיסיות שנרכשו ותשלומים בתהליך אינם משתנים.
        כרטיסייה שאינה נחוצה אפשר להשבית. כרטיסיות חדר סדנאות מוצגות במחירון ואינן נמכרות ברכישה עצמאית.
      </p>
      <div className="card overflow-x-auto">
        <table className="table-base [&_td]:px-2! [&_th]:px-2!">
          <thead>
            <tr>
              <th scope="col">שם הכרטיסייה</th>
              <th scope="col">מספר שעות</th>
              <th scope="col">מחיר כולל (₪)</th>
              <th scope="col">מחיר לשעה</th>
              <th scope="col">חדר סדנאות</th>
              <th scope="col">פעילה</th>
              {rows.some((r) => !r.id) && (
                <th scope="col">
                  <span className="sr-only">ביטול הוספה</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const v = toInput(r);
              return (
                <tr key={r.key}>
                  <td>
                    <input aria-label="שם הכרטיסייה" className="field min-w-32" maxLength={MAX_CARD_NAME} value={r.name} onChange={(e) => update(r.key, { name: e.target.value })} />
                  </td>
                  <td>
                    <input aria-label="מספר שעות" inputMode="numeric" dir="ltr" className="field w-20" value={r.hours} onChange={(e) => update(r.key, { hours: e.target.value })} />
                  </td>
                  <td>
                    <input aria-label="מחיר כולל" inputMode="decimal" dir="ltr" className="field w-24" value={r.price} onChange={(e) => update(r.key, { price: e.target.value })} />
                  </td>
                  <td className="whitespace-nowrap tabular-nums">{v.hours > 0 && v.priceAgorot > 0 ? shekel(Math.round(v.priceAgorot / v.hours)) : "—"}</td>
                  <td>
                    {/* הסוג נקבע ביצירה: שינוי שלו הוא כרטיסייה אחרת */}
                    <input aria-label="כרטיסיית חדר סדנאות" type="checkbox" className="w-5 h-5" checked={r.workshop} disabled={!!r.id} onChange={(e) => update(r.key, { workshop: e.target.checked })} />
                  </td>
                  <td>
                    <input aria-label="כרטיסייה פעילה" type="checkbox" className="w-5 h-5" checked={r.active} onChange={(e) => update(r.key, { active: e.target.checked })} />
                  </td>
                  {rows.some((x) => !x.id) && (
                    <td>
                      {!r.id && (
                        <button type="button" className="btn btn-ghost px-3! py-2.5!" aria-label="ביטול הוספת השורה" title="ביטול הוספת השורה" onClick={() => removeRow(r.key)} disabled={busy}>
                          <Icon name="x" className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {problem && <Alert tone="error">{problem}</Alert>}
      {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
      <div className="flex flex-wrap gap-2">
        <button type="button" className="btn btn-secondary" onClick={addRow} disabled={busy}>
          הוספת כרטיסייה
        </button>
        <button type="button" className="btn btn-primary" onClick={save} disabled={busy || problem !== null}>
          {busy ? "שומר..." : "שמירה"}
        </button>
      </div>
    </section>
  );
}
