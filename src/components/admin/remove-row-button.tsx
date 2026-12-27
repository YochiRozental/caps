"use client";

import { Icon } from "@/components/ui";

/** ביטול שורה חדשה שטרם נשמרה, בטבלאות התמחור. שורות שמורות אינן נמחקות, רק מושבתות */
export function RemoveRowButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="btn btn-ghost px-3! py-2.5!" aria-label="ביטול הוספת השורה" title="ביטול הוספת השורה" onClick={onClick} disabled={disabled}>
      <Icon name="x" className="w-4 h-4" />
    </button>
  );
}
