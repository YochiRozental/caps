/**
 * המרת משמרות קיימות למודל 12 המפגשים. ברירת המחדל היא dry-run: מדפיס לכל משמרת את המצב לפני ואחרי ואת החריגים, בלי לכתוב.
 *
 *   npx tsx scripts/convert-sessions.ts                                  # dry-run (קריאה בלבד)
 *   npx tsx scripts/convert-sessions.ts --apply --admin=<adminUserId>     # המרה בפועל (מסד מקומי בלבד)
 *   ... --allow-remote                                                    # מסד מרוחק: רק באישור מפורש ואחרי גיבוי
 *
 * בטיחות: מסרב לכתוב למסד שאינו מקומי בלי --allow-remote. ההמרה אידמפוטנטית וטרנזקציונית לכל משמרת; משמרת שאינה חד-משמעית
 * מסומנת לבדיקה ידנית בלי שינוי נתונים. הפלט כולל מזהים פנימיים בלבד (ללא שמות, טלפונים או פרטים אישיים).
 */
import "dotenv/config";
import { prisma } from "../src/lib/prisma";
import { conversionSummary, convertLegacyShifts } from "../src/lib/shifts/convert";

const args = process.argv.slice(2);
const apply = args.includes("--apply");
const adminId = args.find((a) => a.startsWith("--admin="))?.slice("--admin=".length);
const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL לא מוגדר");
  process.exit(1);
}
const host = new URL(url).hostname;
const local = ["localhost", "127.0.0.1", "::1"].includes(host);
if (apply && !local && !args.includes("--allow-remote")) {
  console.error("סירוב: המרה בפועל מול מסד מרוחק דורשת --allow-remote (רק באישור מפורש ואחרי גיבוי)");
  process.exit(1);
}
if (apply && !adminId) {
  console.error("נדרש --admin=<מזהה מנהל> לתיעוד ההמרה");
  process.exit(1);
}

async function main() {
  const reports = await convertLegacyShifts({ apply, adminId });
  for (const r of reports) {
    console.log(JSON.stringify({ shiftId: r.shiftId, outcome: r.outcome, reasons: r.reasons, before: r.before, after: r.after }));
  }
  console.log(`[convert-sessions] ${apply ? "APPLY" : "DRY-RUN"}`, JSON.stringify(conversionSummary(reports)));
}

main()
  .catch((err) => {
    console.error("[convert-sessions] failed", err instanceof Error ? err.message : "unknown");
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
