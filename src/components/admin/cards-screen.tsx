"use client";

import { CardsManager } from "@/components/admin/cards-manager";
import { CatalogTab } from "@/components/admin/catalog-tab";
import { ScreenTabs } from "@/components/admin/screen-tabs";

/** ניהול כרטיסיות: רשימת הכרטיסיות של הלקוחות, והגדרת הכרטיסיות שאפשר לרכוש */
export function CardsScreen({ financeEnabled }: { financeEnabled: boolean }) {
  return (
    <ScreenTabs
      idPrefix="acards"
      label="ניהול כרטיסיות"
      tabs={[
        { id: "cards", label: "כרטיסיות", content: () => <CardsManager financeEnabled={financeEnabled} /> },
        { id: "catalog", label: "כרטיסיות ומחירים", content: () => <CatalogTab /> },
      ]}
    />
  );
}
