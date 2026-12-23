"use client";

import { useState } from "react";
import { SectionTitle } from "@/components/ui";
import { BookingsManager } from "@/components/admin/bookings-manager";
import { CardsManager } from "@/components/admin/cards-manager";
import { AdminShifts } from "@/components/shifts/admin-shifts";
import type { CustomerRef } from "@/components/admin/shared";

/** שלושת אזורי הניהול בכרטיס הלקוח. שינוי באחד (למשל ניצול יתרה בהזמנה) מרענן גם את האחרים */
export function CustomerSections({ customer, financeEnabled, shiftsEnabled }: { customer: CustomerRef; financeEnabled: boolean; shiftsEnabled: boolean }) {
  const [version, setVersion] = useState(0);
  const changed = () => setVersion((v) => v + 1);
  return (
    <div className="space-y-10">
      <section aria-label="ההזמנות של הלקוח" className="space-y-3">
        <SectionTitle>ההזמנות של הלקוח</SectionTitle>
        <BookingsManager customer={customer} financeEnabled={financeEnabled} shiftsEnabled={shiftsEnabled} version={version} onChanged={changed} />
      </section>
      <section aria-label="הכרטיסיות של הלקוח" className="space-y-3">
        <SectionTitle>הכרטיסיות של הלקוח</SectionTitle>
        <CardsManager customer={customer} financeEnabled={financeEnabled} version={version} onChanged={changed} />
      </section>
      {shiftsEnabled && (
        <section aria-label="המשמרות והססיות של הלקוח" className="space-y-3">
          <SectionTitle>המשמרות והססיות של הלקוח</SectionTitle>
          <AdminShifts customer={customer} version={version} onChanged={changed} />
        </section>
      )}
    </div>
  );
}
