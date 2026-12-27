import { hhmm, type ShiftWindowDef } from "@/lib/shifts/windows";

/** מחירון משמרות קבועות: חלון שעות, תדירות, מחיר ל-4 מפגשים כולל מע"מ והתחייבות מינימלית. מוצג ללקוח לפי שעות המשמרות הפעילות */
export function ShiftPriceTable({ windows }: { windows: ShiftWindowDef[] }) {
  const active = windows.filter((w) => w.active);
  if (active.length === 0) return null;
  return (
    <div className="card overflow-hidden" data-testid="shift-price-table">
      <h3 className="font-display text-lg font-bold text-stone-900 px-5 pt-5">מחירון כולל מע&quot;מ עבור חדר קבוע בשעות קבועות</h3>
      <div className="overflow-x-auto">
        <table className="table-base">
          <thead>
            <tr>
              <th scope="col">שעות המשמרת</th>
              <th scope="col">תדירות</th>
              <th scope="col">מחיר לקפסולה (4 מפגשים)</th>
              <th scope="col">סה&quot;כ ל-12 מפגשים</th>
              <th scope="col">מחיר לחדר סדנאות</th>
              <th scope="col">תקופה</th>
            </tr>
          </thead>
          <tbody>
            {active.map((w) => (
              <tr key={w.id}>
                <td className="tabular-nums">
                  {hhmm(w.startMinutes)} עד {hhmm(w.endMinutes)}
                </td>
                <td>
                  יום קבוע
                  <br />
                  בחדר קבוע
                  <br />
                  פעם בשבוע
                </td>
                <td className="tabular-nums">
                  <strong>{w.monthlyPriceAgorot / 100} ₪</strong>
                </td>
                <td className="tabular-nums">{(w.monthlyPriceAgorot * 3) / 100} ₪</td>
                <td className="tabular-nums">
                  <strong>{w.workshopMonthlyPriceAgorot / 100} ₪</strong>
                  <br />
                  <span className="text-xs text-stone-500">{(w.workshopMonthlyPriceAgorot * 3) / 100} ₪ ל-12 מפגשים</span>
                </td>
                <td>12 מפגשים, עסקה אחת (תשלום אחד, או פריסה לפי סכום)</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
