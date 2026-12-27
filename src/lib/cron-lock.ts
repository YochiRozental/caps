import type { PrismaClient } from "@/generated/prisma/client";
import { isUniqueViolation } from "@/lib/payments/shared";
import { CRON_STALE_RUN_MS } from "@/lib/shifts/policy";

/**
 * נעילת ריצה לעבודה מתוזמנת על בסיס CronRun הקיים: שורת RUNNING אחת לכל עבודה (אינדקס ייחודי חלקי במסד), כך שהפעלה
 * כפולה או מקבילה של המתזמן לא מריצה את העבודה פעמיים. ריצה שנתקעה מעבר ל-CRON_STALE_RUN_MS נלקחת. זהה בעקרונותיו
 * לנעילה של חיוב המשמרות (billing.ts), לשימוש בעבודות נוספות.
 */
export async function acquireCronRun(db: Pick<PrismaClient, "cronRun">, params: { job: string; period: string; trigger: string; now: Date }) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await db.cronRun.create({ data: { job: params.job, period: params.period, trigger: params.trigger, startedAt: params.now } });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const running = await db.cronRun.findFirst({ where: { job: params.job, status: "RUNNING" } });
      if (running && params.now.getTime() - running.startedAt.getTime() < CRON_STALE_RUN_MS) return null;
      if (running) {
        await db.cronRun.updateMany({ where: { id: running.id, status: "RUNNING" }, data: { status: "FAILED", finishedAt: params.now, summary: { reason: "stale_run_taken_over" } } });
      }
    }
  }
  return null;
}

/** סיום ריצה: סטטוס וסיכום מספרי בלבד (ללא פרטי לקוחות, טוקנים או הודעות שגיאה מלאות) */
export async function finishCronRun(db: Pick<PrismaClient, "cronRun">, runId: string, status: "SUCCEEDED" | "PARTIAL" | "FAILED", summary: Record<string, unknown>) {
  await db.cronRun.update({ where: { id: runId }, data: { status, finishedAt: new Date(), summary: summary as never } });
}
