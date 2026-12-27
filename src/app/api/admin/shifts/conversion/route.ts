import { NextResponse } from "next/server";
import { conversionSummary, convertLegacyShifts } from "@/lib/shifts/convert";
import { gateProvider, notFound, requireAdminUser, shiftErrorResponse } from "@/lib/shifts/http";

/**
 * dry-run בלבד של המרת משמרות קיימות למודל 12 המפגשים: מצב לפני/אחרי וחריגים, בלי לכתוב דבר. ההמרה בפועל רצה רק
 * מהסקריפט scripts/convert-sessions.ts, באישור מפורש ואחרי גיבוי.
 */
export async function GET() {
  if (!gateProvider()) return notFound();
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    const reports = await convertLegacyShifts({ apply: false });
    return NextResponse.json({ summary: conversionSummary(reports), reports });
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
