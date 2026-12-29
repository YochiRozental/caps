import { prisma } from "@/lib/prisma";
import { yemotClientFromEnv } from "@/lib/calls/yemot/client";
import { syncYemotCalls } from "@/lib/calls/yemot/sync";

/**
 * סנכרון כל דקה בתוך שרת האתר, ללא שירות נוסף. כשהשרת כבוי או רדום אין סנכרון, והסבב הבא משלים מהדוחות של ימות.
 * בלי מפתח (YEMOT_CALLLOG_API_KEY) לא קורה דבר.
 */
export function startCallSync(intervalMs = 60_000) {
  if (!process.env.DATABASE_URL || !yemotClientFromEnv()) return;
  const tick = () => void syncYemotCalls(prisma)?.catch(() => console.error("[calls] sync failed: state"));
  setInterval(tick, intervalMs).unref();
  setTimeout(tick, 5_000).unref();
}
