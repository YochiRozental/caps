"use client";

import { useEffect, useState } from "react";
import { Dialog } from "@/components/shifts/bits";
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

type Person = { id: string; name: string; email: string | null; phone: string | null; status: string };

/** בחירת לקוח לפעולה ידנית מהמסך המרכזי. רק לקוחות מאושרים ניתנים לבחירה (השרת אוכף זאת בכל פעולה) */
export function CustomerPickDialog({ title, onPick, onClose }: { title: string; onPick: (c: CustomerRef) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [people, setPeople] = useState<Person[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      if (q.trim().length < 2) return setPeople(null);
      const res = await fetch(`/api/admin/users?search=${encodeURIComponent(q.trim())}`);
      const data = await res.json().catch(() => null);
      if (!cancelled) setPeople(Array.isArray(data) ? data : []);
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [q]);

  return (
    <Dialog title={title} labelId="pick-customer" onClose={onClose}>
      <div className="space-y-3 text-sm">
        <div>
          <label className="field-label" htmlFor="pick-q">חיפוש לקוח (שם, אימייל או טלפון)</label>
          <input id="pick-q" className="field" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {people && people.length === 0 && <p className="text-stone-500" role="status">לא נמצאו לקוחות.</p>}
        {people && people.length > 0 && (
          <ul className="card divide-y divide-cream-100 max-h-60 overflow-y-auto">
            {people.map((p) => (
              <li key={p.id}>
                <button type="button" className="w-full text-right p-2.5 hover:bg-brand-50 disabled:opacity-50 disabled:cursor-not-allowed" disabled={p.status !== "APPROVED"} onClick={() => onPick({ id: p.id, name: p.name, status: p.status })}>
                  <span className="font-semibold">{p.name}</span>
                  <span className="text-stone-500"> · {p.email ?? p.phone ?? "—"}</span>
                  {p.status !== "APPROVED" && <span className="text-stone-500"> · לא מאושר</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end">
          <button type="button" className="btn btn-secondary" onClick={onClose}>חזרה</button>
        </div>
      </div>
    </Dialog>
  );
}
