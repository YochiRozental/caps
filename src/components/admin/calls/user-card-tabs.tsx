"use client";

import type { ReactNode } from "react";
import { ScreenTabs } from "@/components/admin/screen-tabs";
import { CallsScreen } from "./calls-screen";

/** כרטיס המשתמש בניהול: פעילות הלקוח ולצידה היסטוריית השיחות */
export function UserCardTabs({ userId, children }: { userId: string; children: ReactNode }) {
  return (
    <ScreenTabs
      idPrefix="user-card"
      label="אזורי כרטיס המשתמש"
      tabs={[
        { id: "activity", label: "פעילות", content: () => children },
        { id: "calls", label: "שיחות", content: () => <CallsScreen userId={userId} /> },
      ]}
    />
  );
}
