import "dotenv/config";
import { createIvrApp } from "@/ivr/app";
import { readLineConfig } from "@/ivr/config";
import { lineHandler } from "@/ivr/flows/entry";
import { YemotRecordings } from "@/ivr/recordings/store";
import { databaseTarget, isTestDatabase } from "@/lib/payments/sim-provider";
import { createIvrCallRecorder } from "@/lib/calls/ivr-recorder";
import { prisma } from "@/lib/prisma";

const secret = process.env.IVR_SHARED_SECRET;
if (!secret) {
  throw new Error(
    "IVR_SHARED_SECRET לא מוגדר ב-.env. יש להגדיר מחרוזת סודית אקראית כדי שרק ימות המשיח יוכל לקרוא לנתיב הזה."
  );
}

// כשל סגור: קונפיגורציה אסורה (למשל תשלום מדומה מחוץ לבדיקות) מפילה את העלייה
const config = readLineConfig();
// הקלטות המערכת: בלי מפתח אין פניות לימות, והכול מוקרא
const recordingsKey = process.env.YEMOT_RECORDINGS_API_KEY?.trim();
const recordings = recordingsKey ? new YemotRecordings(recordingsKey) : undefined;
const app = createIvrApp({ secret, line: lineHandler(config, recordings), onCallEvent: createIvrCallRecorder(prisma) });

const port =
  Number(process.env.PORT) ||
  Number(process.env.IVR_PORT) ||
  3001;
const target = databaseTarget();

/** כשל סגור: תשלום מדומה מותר רק כשהמסד המחובר מסומן כמסד הבדיקות. אחרת השירות לא עולה */
async function main() {
  if (config.simulate && !(await isTestDatabase(prisma))) {
    throw new Error(`המסד ${target?.database}@${target?.host} אינו מסומן כמסד בדיקות. השירות לא עולה.`);
  }
  recordings?.refreshIfStale();
  app.listen(port, () => {
    console.log(`[ivr] systemRecordings=${recordings ? "yemot" : "off"}`);
    console.log(`[ivr] Yemot IVR server listening on port ${port}`);
    // הנתיב כולל את IVR_SHARED_SECRET, ולכן לא מודפס ללוג. מציגים רק את התבנית
    console.log(`[ivr] שלוחת API אחת (api_url_post=yes) -> http://<your-domain>:${port}/line-<IVR_SHARED_SECRET>`);
    console.log(`[ivr] testers=${config.testers ? config.testers.size : "unrestricted"} simulatedPayments=${config.simulate}`);
    console.log(`[ivr] database=${target?.database}@${target?.host} testDatabaseVerified=${config.simulate}`);
  });
}

main().catch((error) => {
  console.error("[ivr]", error instanceof Error ? error.message : error);
  process.exit(1);
});
