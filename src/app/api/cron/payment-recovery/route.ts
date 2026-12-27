import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { getFlowProvider } from "@/lib/payments/flow";
import { recoveryLogLine, runPaymentRecovery } from "@/lib/payments/recovery";
import { expireStaleHolds } from "@/lib/payments/booking-payment";
import { expireStaleShiftPurchases } from "@/lib/shifts/purchase";
import { handleStalePendingPayments } from "@/lib/payments/stale-pending";
import { retryPendingNewUserAlerts } from "@/lib/new-user-alert";
import { retryPendingOpsAlerts } from "@/lib/payments/ops-alerts";
import { acquireCronRun, finishCronRun } from "@/lib/cron-lock";
import { prisma } from "@/lib/prisma";
import { isShiftsEnabled } from "@/lib/shifts/flag";
import { runShiftMaintenanceIfDue } from "@/lib/shifts/maintenance";

const PAYMENT_RECOVERY_JOB = "payment-recovery";

/**
 * התאוששות תשלומים ממתינים (ראו recovery.ts), למתזמן חיצוני (למשל Render Cron כל 10-15 דקות). כמו shift-billing:
 * מוגנת ב-CRON_SECRET (לפחות 24 תווים) ב-Authorization: Bearer, בהשוואה בזמן קבוע. בלי ספק תשלום פעיל או בלי סוד:
 * 404, כאילו אינה קיימת. הריצה אידמפוטנטית (אותו finalize כמו התראה), ולכן הפעלה כפולה או ניסיון חוזר בטוחים.
 * התשובה כוללת מספרים בלבד.
 */
const MIN_SECRET_LENGTH = 24;

const digest = (value: string) => createHash("sha256").update(value).digest();

/** תחזוקת המשמרות היומית רוכבת על אותו Cron (בלי שירות נוסף). לעולם אינה משנה את תוצאת ההתאוששות */
async function maintainSessions(now: Date) {
  if (!isShiftsEnabled()) return;
  try {
    const result = await runShiftMaintenanceIfDue({ trigger: "cron", now });
    if (result?.outcome === "DONE") console.log(`[shifts] maintenance ${result.status} ended=${result.summary.ended} makeupGranted=${result.summary.makeupGranted}`);
  } catch (err) {
    console.error("[shifts] maintenance failed", err instanceof Error ? err.name : "unknown");
  }
}

export async function POST(request: Request) {
  const provider = getFlowProvider();
  const secret = process.env.CRON_SECRET;
  if (!provider || !secret || secret.length < MIN_SECRET_LENGTH) return NextResponse.json({ error: "לא נמצא" }, { status: 404 });

  const header = request.headers.get("authorization") ?? "";
  const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!timingSafeEqual(digest(presented), digest(secret))) return NextResponse.json({ error: "אין הרשאה" }, { status: 401 });

  const started = performance.now();
  const now = new Date();
  // ריצת בדיקה מבודדת (?dryRun=1): אותה הרשאה, אותה נעילה ואותה סריקה, בלי פנייה ל-Make ובלי שום שינוי בתשלומים.
  // holdMs (עד 5 שניות, רק בריצת בדיקה) מחזיק את הנעילה כדי לבדוק שהרצה מקבילה נחסמת
  const q = new URL(request.url).searchParams;
  const dryRun = q.get("dryRun") === "1";
  const holdMs = dryRun ? Math.min(5_000, Math.max(0, Number(q.get("holdMs")) || 0)) : 0;
  // ריצה אחת בכל רגע (CronRun): הפעלה כפולה של המתזמן לא מריצה במקביל. ריצה מקבילה מדווחת כהצלחה מוגנת
  const run = await acquireCronRun(prisma, { job: PAYMENT_RECOVERY_JOB, period: now.toISOString().slice(0, 7), trigger: dryRun ? "dry-run" : "cron", now });
  if (!run) return NextResponse.json({ status: "DONE", skipped: "ALREADY_RUNNING" });
  if (dryRun) {
    try {
      const summary = await runPaymentRecovery({ provider, now, dryRun: true });
      const stale = await handleStalePendingPayments({ provider, now, dryRun: true });
      if (holdMs) await new Promise((r) => setTimeout(r, holdMs));
      // פנייה אחת לתרחיש האימות ב-Make לכל תשלום שהיה נבדק, ועוד אחת לכל תשלום שהיה מסומן מעל 48 שעות
      const makeVerifyCalls = summary.checked + stale.stale;
      console.log(`${recoveryLogLine(summary, performance.now() - started)} dryRun=1 makeVerifyCalls=${makeVerifyCalls}`);
      await finishCronRun(prisma, run.id, "SUCCEEDED", { dryRun: true, scanned: summary.scanned, wouldCheck: summary.checked, wouldFlagStale: stale.stale, makeVerifyCalls });
      return NextResponse.json({ status: "DONE", dryRun: true, ...summary, stale, makeVerifyCalls });
    } catch (err) {
      await finishCronRun(prisma, run.id, "FAILED", { dryRun: true, error: err instanceof Error ? err.name : "unknown" }).catch(() => {});
      return NextResponse.json({ error: "הריצה נכשלה" }, { status: 500 });
    }
  }
  // אחרי ההתאוששות (גם אם נכשלה): ראו maintainSessions
  try {
    // החזקות שפקעו: ביטול, סגירת תשלום ממתין ושחרור הנחת ההתנסות השמורה. קודם להתאוששות, כדי שתשלום שבוטל ייסרק בה.
    // כשל כאן אינו עוצר את ההתאוששות (תשלום שהתקבל חשוב יותר מניקיון)
    const holds = await expireStaleHolds({ provider, now }).catch((err) => {
      console.error("[payments] expire stale holds failed", err instanceof Error ? err.name : "unknown");
      return { expired: 0, failed: true as const };
    });
    // רכישות משמרת שהחזקתן פקעה: אימות מול הספק, ואז הפעלה (אם שולם) או שחרור המפגשים. כשל כאן אינו עוצר את ההתאוששות
    const shiftHolds = await expireStaleShiftPurchases({ provider, now }).catch((err) => {
      console.error("[payments] expire stale shift purchases failed", err instanceof Error ? err.name : "unknown");
      return { checked: 0, released: 0, activated: 0, failed: true as const };
    });
    const summary = await runPaymentRecovery({ provider, now });
    // תשלומים ממתינים מעל 48 שעות: אימות אחרון אחד וסימון לבירור מנהל (ללא ביטול או חיוב אוטומטי)
    const stale = await handleStalePendingPayments({ provider, now });
    // התראות למנהל שלא נשלחו (למשל SMTP לא זמין): ניסיון חוזר, לכל היותר פעם בחלון לכל התראה
    const alertsRetried = await retryPendingOpsAlerts({ now });
    // התראות "משתמש חדש ממתין לאישור" שלא נשלחו: נמען ומנגנון נפרדים מהתראות התשלום. אינה זורקת ואינה משפיעה על תוצאת הריצה
    const newUserAlertsRetried = await retryPendingNewUserAlerts({ now });
    console.log(`${recoveryLogLine(summary, performance.now() - started)} alertsRetried=${alertsRetried} newUserAlertsRetried=${newUserAlertsRetried} holdsExpired=${holds.expired} shiftPurchasesReleased=${shiftHolds.released}`);
    const failed = summary.errors > 0 || stale.errors > 0 || "failed" in holds || "failed" in shiftHolds;
    await finishCronRun(prisma, run.id, failed ? "PARTIAL" : "SUCCEEDED", { ...summary, stale, alertsRetried, holdsExpired: holds.expired, shiftPurchasesReleased: shiftHolds.released });
    return NextResponse.json({ status: "DONE", ...summary, stale, alertsRetried, holdsExpired: holds.expired, shiftPurchasesReleased: shiftHolds.released });
  } catch (err) {
    console.error("[payments] recovery failed", err instanceof Error ? err.name : "unknown");
    await finishCronRun(prisma, run.id, "FAILED", { error: err instanceof Error ? err.name : "unknown" }).catch(() => {});
    return NextResponse.json({ error: "הריצה נכשלה" }, { status: 500 });
  } finally {
    await maintainSessions(now);
  }
}
