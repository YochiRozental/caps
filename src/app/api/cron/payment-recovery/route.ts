import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getFlowProvider } from "@/lib/payments/flow";
import { recoveryLogLine, runPaymentRecovery } from "@/lib/payments/recovery";
import { handleStalePendingPayments } from "@/lib/payments/stale-pending";
import { retryPendingOpsAlerts } from "@/lib/payments/ops-alerts";
import { acquireCronRun, finishCronRun } from "@/lib/cron-lock";
import { prisma } from "@/lib/prisma";

const PAYMENT_RECOVERY_JOB = "payment-recovery";

/**
 * התאוששות תשלומים ממתינים (ראו recovery.ts), למתזמן חיצוני (למשל Render Cron כל 10-15 דקות). כמו shift-billing:
 * מוגנת ב-CRON_SECRET (לפחות 24 תווים) ב-Authorization: Bearer, בהשוואה בזמן קבוע. בלי ספק תשלום פעיל או בלי סוד:
 * 404, כאילו אינה קיימת. הריצה אידמפוטנטית (אותו finalize כמו התראה), ולכן הפעלה כפולה או ניסיון חוזר בטוחים.
 * התשובה כוללת מספרים בלבד.
 */
const MIN_SECRET_LENGTH = 24;

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function POST(request: Request) {
  const provider = getFlowProvider();
  const secret = process.env.CRON_SECRET;
  if (!provider || !secret || secret.length < MIN_SECRET_LENGTH) return NextResponse.json({ error: "לא נמצא" }, { status: 404 });

  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!timingSafeEqual(digest(presented), digest(secret))) return NextResponse.json({ error: "אין הרשאה" }, { status: 401 });

  const started = performance.now();
  const now = new Date();
  // ריצה אחת בכל רגע (CronRun): הפעלה כפולה של המתזמן לא מריצה במקביל. ריצה מקבילה מדווחת כהצלחה מוגנת
  const run = await acquireCronRun(prisma, { job: PAYMENT_RECOVERY_JOB, period: now.toISOString().slice(0, 7), trigger: "cron", now });
  if (!run) return NextResponse.json({ status: "DONE", skipped: "ALREADY_RUNNING" });
  try {
    const summary = await runPaymentRecovery({ provider, now });
    // תשלומים ממתינים מעל 48 שעות: אימות אחרון אחד וסימון לבירור מנהל (ללא ביטול או חיוב אוטומטי)
    const stale = await handleStalePendingPayments({ provider, now });
    // התראות למנהל שלא נשלחו (למשל SMTP לא זמין): ניסיון חוזר, לכל היותר פעם בחלון לכל התראה
    const alertsRetried = await retryPendingOpsAlerts({ now });
    console.log(`${recoveryLogLine(summary, performance.now() - started)} alertsRetried=${alertsRetried}`);
    const failed = summary.errors > 0 || stale.errors > 0;
    await finishCronRun(prisma, run.id, failed ? "PARTIAL" : "SUCCEEDED", { ...summary, stale, alertsRetried });
    return NextResponse.json({ status: "DONE", ...summary, stale, alertsRetried });
  } catch (err) {
    console.error("[payments] recovery failed", err instanceof Error ? err.name : "unknown");
    await finishCronRun(prisma, run.id, "FAILED", { error: err instanceof Error ? err.name : "unknown" }).catch(() => {});
    return NextResponse.json({ error: "הריצה נכשלה" }, { status: 500 });
  }
}
