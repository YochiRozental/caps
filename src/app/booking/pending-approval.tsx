"use client";

import { createContext, useContext } from "react";

/** null = אין המתנה לאישור (לא מחובר, מאושר או חסום). הערך נקבע בשרת ב-layout */
export type PendingApproval = { missingDetails: boolean } | null;

const PendingApprovalContext = createContext<PendingApproval>(null);

export function PendingApprovalProvider({ value, children }: { value: PendingApproval; children: React.ReactNode }) {
  return <PendingApprovalContext.Provider value={value}>{children}</PendingApprovalContext.Provider>;
}

export const usePendingApproval = () => useContext(PendingApprovalContext);
