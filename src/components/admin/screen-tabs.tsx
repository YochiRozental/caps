"use client";

import { useState, type ReactNode } from "react";
import { onTablistKeyDown, tabPanelProps, tabProps } from "@/components/a11y/tabs";

/** לשוניות של עמוד ניהול: רשימה ראשית ולשונית הגדרות. לשונית בודדת מוצגת בלי סרגל */
export function ScreenTabs({ idPrefix, label, tabs }: { idPrefix: string; label: string; tabs: { id: string; label: string; content: () => ReactNode }[] }) {
  const [tab, setTab] = useState(tabs[0].id);
  if (tabs.length === 1) return <>{tabs[0].content()}</>;
  return (
    <div className="space-y-6">
      <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto" onKeyDown={(e) => onTablistKeyDown(e, idPrefix, tabs.map((t) => t.id), tab, setTab)}>
        {tabs.map((t) => (
          <button
            key={t.id}
            {...tabProps(idPrefix, t.id, tab === t.id)}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap ${tab === t.id ? "bg-brand-600 text-white" : "bg-cream-100 text-stone-600"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div {...tabPanelProps(idPrefix, tab)}>{tabs.find((t) => t.id === tab)!.content()}</div>
    </div>
  );
}
