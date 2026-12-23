"use client";

import { useEffect, useId, useState } from "react";
import { api } from "@/lib/payments/client";
import type { CustomerRef } from "@/components/admin/shared";
import type { CustomerScope } from "@/lib/admin/customer-search";

type Person = { id: string; name: string; email: string | null; phone: string | null; status: string };

/**
 * שדה בחירת הלקוח בניהול: לחיצה פותחת מיד את כל הלקוחות הזכאים (ממוינים לפי שם), וכל תו מצמצם את הרשימה לפי שם פרטי,
 * שם משפחה, טלפון, תעודת זהות או אימייל. מי זכאי ומה תואם נקבע בשרת.
 */
export function CustomerPicker({ scope = "ORDER", label = "לקוח", selected, excludeId, autoFocus, onPick }: { scope?: CustomerScope; label?: string; selected?: CustomerRef | null; excludeId?: string; autoFocus?: boolean; onPick: (c: CustomerRef) => void }) {
  const id = useId();
  const listId = `${id}list`;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [result, setResult] = useState<{ q: string; people: Person[]; error?: string } | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // הקלדה: השהיה קצרה בין תווים. פתיחה ומחיקה (טקסט ריק): מיד
    const t = setTimeout(async () => {
      const res = await api<{ customers: Person[] }>(`/api/admin/customers?scope=${scope}&q=${encodeURIComponent(q.trim())}`);
      if (cancelled) return;
      setResult(res.ok ? { q, people: (res.data as { customers: Person[] }).customers } : { q, people: [], error: res.data.error ?? "לא ניתן לטעון את רשימת הלקוחות" });
      setActive(0);
    }, q.trim() ? 150 : 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [open, q, scope]);

  const people = (result?.people ?? []).filter((p) => p.id !== excludeId);
  const current = !!result && result.q === q;

  function pick(p: Person) {
    setOpen(false);
    setQ("");
    onPick({ id: p.id, name: p.name, status: p.status });
  }

  function move(to: number) {
    const next = Math.max(0, Math.min(people.length - 1, to));
    setActive(next);
    document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) return setOpen(true);
      move(active + (e.key === "ArrowDown" ? 1 : -1));
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (open && current && people[active]) pick(people[active]);
    } else if (e.key === "Escape" && open) {
      e.stopPropagation();
      setOpen(false);
      setQ("");
    }
  }

  return (
    <div className="space-y-2 text-sm">
      <div>
        <label className="field-label" htmlFor={id}>{label} (שם, טלפון, תעודת זהות או אימייל)</label>
        <input
          id={id}
          className="field"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && people[active] ? `${listId}-${active}` : undefined}
          autoComplete="off"
          autoFocus={autoFocus}
          placeholder="בחירה מהרשימה או הקלדה לחיפוש"
          value={open ? q : (selected?.name ?? "")}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setQ("");
          }}
          onChange={(e) => {
            setOpen(true);
            setQ(e.target.value);
          }}
          onKeyDown={onKeyDown}
          data-testid="customer-picker"
        />
      </div>
      {open && (
        <>
          {!result && <p className="text-stone-500" role="status">טוען...</p>}
          {result?.error && <p className="text-red-700" role="alert">{result.error}</p>}
          {current && !result.error && people.length === 0 && <p className="text-stone-500" role="status">לא נמצאו לקוחות.</p>}
          {/* לחיצה וגלילה ברשימה אינן מוציאות את הפוקוס מהשדה (ולכן אינן סוגרות אותה) */}
          <ul id={listId} role="listbox" aria-label="לקוחות" className={`card divide-y divide-cream-100 max-h-60 overflow-y-auto ${people.length === 0 ? "hidden" : ""}`} onMouseDown={(e) => e.preventDefault()}>
            {people.map((p, i) => (
              <li key={p.id} id={`${listId}-${i}`} role="option" aria-selected={i === active} className={`cursor-pointer p-2.5 ${i === active ? "bg-brand-50" : "hover:bg-brand-50"}`} onClick={() => pick(p)}>
                <span className="font-semibold">{p.name}</span>
                <span className="text-stone-500"> · {p.email ?? p.phone ?? "—"}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
