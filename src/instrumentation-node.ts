import { startCallSync } from "@/lib/calls/yemot/scheduler";
import { ensureCurrentLegalVersions } from "@/lib/legal";

/**
 * רישום ופרסום גרסאות התקנון ומדיניות הפרטיות הנוכחיות (src/lib/legal.ts) בעליית השרת, כך שמועד הפרסום הוא מועד הפריסה
 * ומשתמשים שנוצרו לפניו נחשבים קיימים ואינם נדרשים לאשר. כשל (למשל מסד לא זמין) רק נרשם ביומן: הגרסה תירשם
 * בשימוש הראשון, והשרת עולה כרגיל.
 */
async function registerLegalVersions() {
  if (!process.env.DATABASE_URL) return;
  try {
    await Promise.race([
      ensureCurrentLegalVersions(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 5000)),
    ]);
  } catch (error) {
    console.error("[legal] could not register current legal document versions at startup:", error);
  }
}

await registerLegalVersions();
startCallSync();
