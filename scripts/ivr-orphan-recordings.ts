/**
 * רשימת הקלטות שם של הרשמות טלפוניות שלא הושלמו (קבצים בימות בלי פנייה במסד). קריאה בלבד: לא מוחק דבר.
 * המחיקה ידנית בממשק הניהול של ימות (תיקייה 99/inquiries), אחרי בדיקת הרשימה. נוהל: docs/IVR-STAGING-SETUP.md.
 *
 * שימוש (מול מסד הבדיקות): DATABASE_URL=... YEMOT_API_KEY=... npx tsx scripts/ivr-orphan-recordings.ts [--hours=24]
 */
import "dotenv/config";
import { PrismaClient } from "../src/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";
import { orphanRecordings, type RemoteFile } from "../src/ivr/recordings/orphans";

const FOLDER = "/99/inquiries";
const hours = Number(process.argv.find((a) => a.startsWith("--hours="))?.slice(8) ?? 24);
const url = process.env.DATABASE_URL;
const token = process.env.YEMOT_API_KEY;
if (!url || !token) {
  console.error("נדרשים DATABASE_URL ו-YEMOT_API_KEY");
  process.exit(1);
}
console.log(`מסד: ${new URL(url).hostname}`);

const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: url }) });
try {
  const res = await fetch("https://www.call2all.co.il/ym/api/GetIVR2Dir", {
    method: "POST",
    body: new URLSearchParams({ token, path: `ivr2:${FOLDER}` }),
  });
  const body = (await res.json()) as { files?: RemoteFile[]; message?: string };
  if (!body.files) throw new Error(`ימות: ${body.message ?? res.status}`);
  const rows = await prisma.lineInquiry.findMany({ select: { recordingPath: true, secondRecordingPath: true, nameRecordingPath: true } });
  const referenced = new Set(rows.flatMap((r) => [r.recordingPath, r.secondRecordingPath, r.nameRecordingPath]).filter((path): path is string => !!path));
  const orphans = orphanRecordings(body.files, referenced, FOLDER, new Date(), hours * 3_600_000);
  console.log(`${orphans.length} הקלטות שם בלי משתמש או פנייה, ישנות מ-${hours} שעות:`);
  for (const file of orphans) console.log(`${file.name}\t${file.mtime}`);
} finally {
  await prisma.$disconnect();
}
