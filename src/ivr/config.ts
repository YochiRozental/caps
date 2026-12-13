import { simulationProblems } from "@/lib/payments/sim-provider";
import { isKnownNonProductionHost } from "@/lib/staging-gate/config";
import { normalizeCallerPhone } from "@/ivr/identify";

type Env = Record<string, string | undefined>;

export interface LineConfig {
  /** רשימת בודקים (מספרים מנורמלים). null = אין הגבלה (ייצור בלבד) */
  testers: ReadonlySet<string> | null;
  /** תשלום מדומה: עבר את תנאי הסביבה (נדרשת גם שורת הסימון במסד) */
  simulate: boolean;
}

/**
 * קונפיגורציית הקו, נבדקת בעלייה. כשל סגור: סביבת בדיקות בלי רשימת בודקים חוסמת את כולם, ומתג הדמיה או רשימת
 * בודקים בסביבה שאינה בדיקות מפילים את העלייה (אפיון §3.1, §3.4).
 */
export function readLineConfig(env: Env = process.env): LineConfig {
  const test = isKnownNonProductionHost("localhost", env);
  if (!test && (env.IVR_SIMULATED_PAYMENTS || env.IVR_TEST_CALLERS)) {
    throw new Error("[ivr] IVR_SIMULATED_PAYMENTS / IVR_TEST_CALLERS אסורים מחוץ לסביבת בדיקות");
  }
  let simulate = false;
  if (env.IVR_SIMULATED_PAYMENTS === "true") {
    const problems = simulationProblems(env);
    if (problems.length > 0) throw new Error(`[ivr] תשלום מדומה חסום: ${problems.join("; ")}`);
    simulate = true;
  }
  const testers = test
    ? new Set((env.IVR_TEST_CALLERS ?? "").split(",").flatMap((p) => normalizeCallerPhone(p) ?? []))
    : null;
  return { testers, simulate };
}
