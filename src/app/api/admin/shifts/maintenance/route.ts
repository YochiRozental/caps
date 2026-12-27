import { NextResponse } from "next/server";
import { runShiftMaintenance } from "@/lib/shifts/maintenance";
import { gateProvider, mutationGuard, notFound, requireAdminUser, shiftErrorResponse } from "@/lib/shifts/http";

/** הפעלה ידנית של תחזוקת המשמרות: אותה פונקציה שה-Cron מריץ, ולכן אידמפוטנטית. פעילה רק כשהשער פתוח; מנהל בלבד */
export async function POST(request: Request) {
  if (!gateProvider()) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  try {
    return NextResponse.json(await runShiftMaintenance({ trigger: "admin-manual" }));
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
