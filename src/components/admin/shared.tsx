"use client";

import { activeFilters, type Filter } from "@/lib/table-filters";

/** הלקוח שמסך הניהול מוגבל אליו (כרטיס לקוח). ללא לקוח = המסך המרכזי */
export type CustomerRef = { id: string; name: string; status: string };

export type Tell = (tone: "success" | "error", text: string) => void;

/** תצוגות מהירות: כל אחת מחליפה את המסננים הפעילים בקבוצה מוגדרת מראש */
export function QuickViews({ views, filters, onSelect }: { views: { label: string; filters: Record<string, Filter> }[]; filters: Record<string, Filter>; onSelect: (f: Record<string, Filter>) => void }) {
  const key = (f: Record<string, Filter>) => JSON.stringify(activeFilters(f).sort((a, b) => a.key.localeCompare(b.key)));
  const current = key(filters);
  return (
    <div className="flex flex-wrap gap-2" role="group" aria-label="תצוגות מהירות">
      {views.map((v) => {
        const on = key(v.filters) === current;
        return (
          <button key={v.label} type="button" aria-pressed={on} onClick={() => onSelect(v.filters)} className={`px-3.5 py-1.5 rounded-xl text-sm font-semibold ${on ? "bg-brand-600 text-white" : "bg-cream-100 text-stone-600"}`}>
            {v.label}
          </button>
        );
      })}
    </div>
  );
}
