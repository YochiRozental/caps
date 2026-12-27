/**
 * הרצה ידנית של תחזוקת המשמרות בסביבת פיתוח (אותה פונקציה שה-Cron מריץ; אידמפוטנטית). אינה גובה דבר.
 *
 *   npx tsx scripts/run-shift-maintenance.ts            # עכשיו
 *   npx tsx scripts/run-shift-maintenance.ts --at=2027-03-01T05:00:00Z   # כאילו הרגע הוא כך (לבדיקות)
 *
 * בטיחות: מסרב לרוץ מול מסד שאינו מקומי, ורק כשהשער פתוח (SHIFTS_ENABLED=true וספק תשלום תקף).
 */
import "dotenv/config";
import { runShiftMaintenance } from "../src/lib/shifts/maintenance";
import { getShiftsProvider } from "../src/lib/shifts/gate";
import { prisma } from "../src/lib/prisma";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL לא מוגדר");
  process.exit(1);
}
const host = new URL(url).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
  console.error(`מסרב לרוץ מול מסד שאינו מקומי (${host})`);
  process.exit(2);
}
if (!getShiftsProvider()) {
  console.error("השער סגור: נדרשים SHIFTS_ENABLED=true וספק תשלום תקף");
  process.exit(3);
}
const at = process.argv.find((a) => a.startsWith("--at="))?.slice(5);
const now = at ? new Date(at) : new Date();
if (Number.isNaN(now.getTime())) {
  console.error("--at לא תקין");
  process.exit(4);
}

runShiftMaintenance({ trigger: "script", now })
  .then((r) => console.log(r.outcome === "DONE" ? `[${r.status}] ${JSON.stringify(r.summary)}` : "[ALREADY_RUNNING]"))
  .catch((e) => {
    console.error("נכשל:", e instanceof Error ? e.name : "error");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
