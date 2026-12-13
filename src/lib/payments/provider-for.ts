import type { PrismaClient } from "@/generated/prisma/client";
import type { PaymentProvider } from "@/lib/payments/provider";
import { SIM_PROVIDER_NAME, SimPaymentProvider, isTestDatabase, simulationProblems } from "@/lib/payments/sim-provider";

/**
 * פעולה על עסקה קיימת (אימות, ביטול, החזר) נעשית מול הספק ששמור על העסקה ולא מול ברירת המחדל של הערוץ (אפיון §3.5).
 * ספק ההדמיה מוחזר רק כשהסביבה מתירה אותו; אחרת נשאר ספק הערוץ, והשירות ידחה את אי ההתאמה (כשל סגור).
 */
export async function providerFor(
  db: PrismaClient,
  providerName: string,
  fallback: PaymentProvider,
  env: Record<string, string | undefined> = process.env,
): Promise<PaymentProvider> {
  if (providerName === fallback.name || providerName !== SIM_PROVIDER_NAME) return fallback;
  if (simulationProblems(env).length > 0 || !(await isTestDatabase(db))) return fallback;
  return new SimPaymentProvider(db);
}
