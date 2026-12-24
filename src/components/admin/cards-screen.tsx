"use client";

import { useState } from "react";
import { CardsManager } from "@/components/admin/cards-manager";
import { CatalogTab } from "@/components/admin/catalog-tab";
import { onTablistKeyDown, tabPanelProps, tabProps } from "@/components/a11y/tabs";

const TABS = [
  { id: "cards", label: "כרטיסיות" },
  { id: "catalog", label: "כרטיסיות ומחירים" },
] as const;

/** ניהול כרטיסיות: רשימת הכרטיסיות של הלקוחות, והגדרת הכרטיסיות שאפשר לרכוש */
export function CardsScreen({ financeEnabled }: { financeEnabled: boolean }) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>("cards");
  return (
    <div className="space-y-6">
      <div role="tablist" aria-label="ניהול כרטיסיות" className="flex gap-1 overflow-x-auto" onKeyDown={(e) => onTablistKeyDown(e, "acards", TABS.map((t) => t.id), tab, (id) => setTab(id as typeof tab))}>
        {TABS.map((t) => (
          <button
            key={t.id}
            {...tabProps("acards", t.id, tab === t.id)}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap ${tab === t.id ? "bg-brand-600 text-white" : "bg-cream-100 text-stone-600"}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div {...tabPanelProps("acards", tab)}>{tab === "cards" ? <CardsManager financeEnabled={financeEnabled} /> : <CatalogTab />}</div>
    </div>
  );
}
