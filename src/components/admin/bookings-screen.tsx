"use client";

import { BookingsManager } from "@/components/admin/bookings-manager";
import { BookingPricingTab } from "@/components/admin/booking-pricing-tab";
import { ScreenTabs } from "@/components/admin/screen-tabs";

/** ניהול הזמנות: רשימת ההזמנות, ומחירי ההזמנה הבודדת (רק כשהניהול הכספי פעיל, כמו ה-API שלהם) */
export function BookingsScreen({ financeEnabled, shiftsEnabled }: { financeEnabled: boolean; shiftsEnabled: boolean }) {
  return (
    <ScreenTabs
      idPrefix="abookings"
      label="ניהול הזמנות"
      tabs={[
        { id: "bookings", label: "הזמנות", content: () => <BookingsManager financeEnabled={financeEnabled} shiftsEnabled={shiftsEnabled} /> },
        ...(financeEnabled ? [{ id: "pricing", label: "תמחור", content: () => <BookingPricingTab /> }] : []),
      ]}
    />
  );
}
