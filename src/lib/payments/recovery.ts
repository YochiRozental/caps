import { prisma } from "@/lib/prisma";
import { finalizePayment } from "@/lib/payments/booking-payment";
import { PrismaMockStore, type MockStore } from "@/lib/payments/mock-store";
import type { PaymentProvider, PaymentRequestResult } from "@/lib/payments/provider";
import { environmentOf } from "@/lib/payments/shared";
import { isTransientVerifyFailure } from "@/lib/payments/verify-errors";
import { SUPERSEDED_FAILURE_CODES } from "@/lib/payments/packages";

/**
 * התאוששות בצד השרת לתשלומים שנשארו ממתינים: הלקוח שילם וסגר את האתר, וההתראה מ-Grow לא הגיעה או נכשלה.
 * מופעל מנקודת קצה מוגנת (POST /api/cron/payment-recovery) על ידי מתזמן חיצוני. אין כאן לוגיקת אימות חדשה:
 * כל תשלום עובר את finalizePayment הקיים - אותו מסלול כמו התראה או בדיקה מהדפדפן (אימות מול Grow דרך תרחיש
 * האימות של המסלול שבו התשלום נוצר, link או process, השוואת סכום, שיוך עסקה לרכישה אחת, זיכוי חד-פעמי).
 *
 * חיסכון בפעולות Make: רק תשלומים בני 2 דקות עד 48 שעות, ועם השהיה שגדלה עם הגיל (כרבע מגיל התשלום, בין 5 דקות
 * ל-6 שעות), כך שתשלום נטוש נבדק כ-20 פעמים בסך הכול ולא בכל ריצה. סימני הבדיקה נשמרים בטבלת ה-KV הקיימת
 * (MockProviderRecord), בלי מיגרציה.
 *
 * לא יוצרים כאן קישורי תשלום: תשלום בלי מזהה ספק מתואם רק אם הספק מוצא בקשה קיימת לפי מפתח ה-idempotency בלי פנייה
 * לרשת (findExistingPaymentRequest). אחרת הוא נשאר כפי שהוא.
 */

export const RECOVERY_MIN_AGE_MS = 2 * 60 * 1000;
/** החלון הרגיל (בדיקות תכופות). מעבר לו התשלום מסומן פעם אחת לבירור מנהל (stale-pending.ts) */
export const RECOVERY_MAX_AGE_MS = 48 * 60 * 60 * 1000;
/**
 * לקישור תשלום של Grow אין תוקף מתועד, ולכן ייתכן תשלום בקישור ישן גם אחרי 48 שעות. "זנב ארוך": עד 30 יום - בדיקה
 * פעם ביום; עד 90 יום - פעם בשבוע. מעבר לכך אין בדיקה אוטומטית (ההתראה מ-Grow עדיין מטופלת, ומומלצת התאמה חודשית ידנית)
 */
export const RECOVERY_DAILY_UNTIL_MS = 30 * 24 * 60 * 60 * 1000;
export const RECOVERY_LONG_TAIL_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const MIN_INTERVAL_MS = 5 * 60 * 1000;
const MAX_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_LIMIT = 20;
/** כמה מועמדים נסרקים לכל בדיקה מותרת (רובם בהשהיה): שאילתה זולה במסד, בלי פנייה ל-Make */
const SCAN_FACTOR = 25;

/**
 * מתי מותר לבדוק שוב תשלום בגיל הזה: עד 48 שעות - כרבע מגילו, בין 5 דקות ל-6 שעות; עד 30 יום - פעם ביום;
 * אחר כך - פעם בשבוע
 */
export function recheckIntervalMs(ageMs: number): number {
  if (ageMs > RECOVERY_DAILY_UNTIL_MS) return 7 * DAY_MS;
  if (ageMs > RECOVERY_MAX_AGE_MS) return DAY_MS;
  return Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.floor(ageMs / 4)));
}

export interface RecoveryCandidate {
  id: string;
  createdAt: Date;
  providerPaymentId: string | null;
  idempotencyKey: string;
}

export interface RecoverySummary {
  /** תשלומים ממתינים בחלון הזמן (עד מגבלת הסריקה) */
  scanned: number;
  /** נבדקו מול הספק בריצה הזו */
  checked: number;
  /** לא הגיע זמנם לפי ההשהיה */
  skippedBackoff: number;
  /** אין מזהה ספק ואין בקשה קיימת לשחזר ממנה (לא נוצר קישור חדש) */
  skippedNoRef: number;
  /** תוצאות finalize לפי outcome (למשל PACKAGE_ACTIVATED, CONFIRMED, PENDING) */
  outcomes: Record<string, number>;
  /** אימות לא זמין זמנית (Make/Grow): ייבדק שוב בריצה הבאה לפי ההשהיה */
  transientFailures: number;
  /** שגיאות אחרות (שם המחלקה בלבד) */
  errors: number;
  /** ריצת בדיקה בלבד: מה היה נבדק מול הספק (מזהה וגיל בשעות). שום פנייה לספק ושום כתיבה */
  dryRun?: { wouldCheck: { id: string; ageHours: number }[] };
}

export interface RecoveryDeps {
  listCandidates(args: { from: Date; to: Date; take: number }): Promise<RecoveryCandidate[]>;
  finalize(paymentId: string): Promise<{ outcome: string }>;
  /** שומר מזהה ספק רק אם עדיין חסר (אותו תנאי כמו ביצירה) */
  attachProviderRef(paymentId: string, providerPaymentId: string): Promise<void>;
  store: MockStore;
}

type RecoveryProvider = PaymentProvider & {
  findExistingPaymentRequest?(idempotencyKey: string): Promise<PaymentRequestResult | null>;
};

const markKey = (paymentId: string) => `recovery-checked:${paymentId}`;

export function defaultRecoveryDeps(provider: PaymentProvider, now: Date): RecoveryDeps {
  return {
    listCandidates: ({ from, to, take }) =>
      prisma.payment.findMany({
        where: {
          provider: provider.name,
          environment: environmentOf(provider),
          createdAt: { gte: from, lte: to },
          OR: [
            { purpose: { in: ["BOOKING", "PACKAGE", "SHIFT_PURCHASE"] }, status: "PENDING" },
            // קישור אשראי שמנהל פתח על חוב של תשלום דחוי: פתוח, או שבוטל אצלנו ואולי שולם בכל זאת (אז הכסף מוחזר)
            { purpose: "DEBT", debtId: { not: null }, status: "PENDING" },
            { purpose: "DEBT", debtId: { not: null }, status: "CANCELLED", providerPaymentId: { not: null }, failureCode: null },
            // משמרת ששוחררה בפקיעת ההחזקה: הקישור ב-Grow נשאר פעיל, ותשלום מאוחר בו מופעל אם המשמרות עדיין פנויות, אחרת מסומן להחזר ידני
            { purpose: "SHIFT_PURCHASE", status: "CANCELLED", failureCode: "hold_expired" },
            // רכישות שהלקוח החליף: הקישור שלהן עשוי להישאר פעיל ב-Grow, ותשלום בהן מכובד אם יאומת
            { purpose: "PACKAGE", status: "CANCELLED", failureCode: { in: [...SUPERSEDED_FAILURE_CODES] } },
            // הזמנות שההחזקה שלהן פקעה או שבוטלו: הקישור ב-Grow נשאר פעיל, ותשלום בו מאוחר חייב להימצא ולהוחזר
            // (finalizeBookingPayment מאמת ומחזיר, ולעולם לא מאשר הזמנה שבוטלה). אותה השהיה מדורגת, בלי פנייה לתשלום
            // שאין לו מזהה ספק (אין קישור שאפשר לשלם בו)
            { purpose: "BOOKING", status: "CANCELLED", providerPaymentId: { not: null }, failureCode: null },
          ],
        },
        select: { id: true, createdAt: true, providerPaymentId: true, idempotencyKey: true },
        // החדשים קודם: הסיכוי שלקוח שילם עכשיו וממתין להפעלה גבוה יותר
        orderBy: { createdAt: "desc" },
        take,
      }),
    finalize: (paymentId) => finalizePayment({ paymentId, provider, now }),
    attachProviderRef: async (paymentId, providerPaymentId) => {
      await prisma.payment.updateMany({ where: { id: paymentId, providerPaymentId: null }, data: { providerPaymentId } });
    },
    store: new PrismaMockStore(prisma),
  };
}

export async function runPaymentRecovery(params: {
  provider: PaymentProvider;
  now?: Date;
  limit?: number;
  deps?: RecoveryDeps;
  /**
   * ריצת בדיקה מבודדת: אותה סריקה ואותה החלטת השהיה, אבל בלי פנייה לספק (Make), בלי סימון "נבדק" ובלי finalize.
   * מחזירה את רשימת התשלומים שהיו נבדקים - כלומר גם את מספר הפניות ל-Make שהריצה האמיתית תבצע
   */
  dryRun?: boolean;
}): Promise<RecoverySummary> {
  const now = params.now ?? new Date();
  const limit = params.limit ?? DEFAULT_LIMIT;
  const provider = params.provider as RecoveryProvider;
  const deps = params.deps ?? defaultRecoveryDeps(provider, now);
  const nowMs = now.getTime();

  const summary: RecoverySummary = { scanned: 0, checked: 0, skippedBackoff: 0, skippedNoRef: 0, outcomes: {}, transientFailures: 0, errors: 0 };
  const candidates = await deps.listCandidates({
    from: new Date(nowMs - RECOVERY_LONG_TAIL_MAX_AGE_MS),
    to: new Date(nowMs - RECOVERY_MIN_AGE_MS),
    take: limit * SCAN_FACTOR,
  });
  summary.scanned = candidates.length;
  if (params.dryRun) summary.dryRun = { wouldCheck: [] };

  for (const c of candidates) {
    if (summary.checked >= limit) break;
    const ageMs = nowMs - c.createdAt.getTime();
    const mark = await deps.store.get<{ at: number }>(markKey(c.id));
    if (mark && nowMs - mark.at < recheckIntervalMs(ageMs)) {
      summary.skippedBackoff++;
      continue;
    }

    let providerPaymentId = c.providerPaymentId;
    if (!providerPaymentId) {
      // אין מזהה ספק (קריסה בין תשובת הספק לשמירה): מחפשים בקשה קיימת בלי לפנות לרשת ובלי ליצור קישור חדש
      const existing = provider.findExistingPaymentRequest ? await provider.findExistingPaymentRequest(c.idempotencyKey) : null;
      if (!existing) {
        summary.skippedNoRef++;
        continue;
      }
      if (!params.dryRun) await deps.attachProviderRef(c.id, existing.providerPaymentId);
      providerPaymentId = existing.providerPaymentId;
    }

    if (summary.dryRun) {
      // ריצת בדיקה: רק רושמים מה היה נבדק (= פנייה אחת לתרחיש האימות ב-Make לכל תשלום)
      summary.checked++;
      summary.dryRun.wouldCheck.push({ id: c.id, ageHours: Math.round(ageMs / 3_600_000) });
      continue;
    }

    // הסימון נשמר לפני האימות: גם כשל (Make לא זמין) נכנס להשהיה, כדי שתקלה ממושכת לא תגרום לבדיקות חוזרות בכל ריצה
    await deps.store.put(markKey(c.id), { at: nowMs });
    summary.checked++;
    try {
      const result = await deps.finalize(c.id);
      summary.outcomes[result.outcome] = (summary.outcomes[result.outcome] ?? 0) + 1;
    } catch (err) {
      if (isTransientVerifyFailure(err)) summary.transientFailures++;
      else summary.errors++;
    }
  }
  return summary;
}

/** שורת לוג אחת לריצה: מספרים בלבד, בלי מזהי תשלום, משתמשים או סכומים */
export function recoveryLogLine(s: RecoverySummary, ms: number): string {
  const outcomes = Object.entries(s.outcomes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join(",");
  return `[payments] recovery scanned=${s.scanned} checked=${s.checked} backoff=${s.skippedBackoff} noRef=${s.skippedNoRef} transient=${s.transientFailures} errors=${s.errors} outcomes=${outcomes || "-"} ms=${Math.round(ms)}`;
}
