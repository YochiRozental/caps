import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { lockRoomZone } from "@/lib/booking";
import { writeAudit } from "@/lib/finance/audit";
import { addDays } from "@/lib/shifts/calendar";
import { findRoomConflicts } from "@/lib/shifts/schedule";
import { groupKey, planSessions12, rebalanceSessions12, SESSIONS_MODEL } from "@/lib/shifts/sessions12";
import { SESSIONS_PER_PAYMENT, SESSIONS_TOTAL } from "@/lib/shifts/sessions-model";

/**
 * המרת משמרות קיימות (מודל שלושה חודשים) למודל 12 המפגשים. עקרונות:
 *  - אין מחיקה: כל המפגשים, ההזמנות, החיובים, הזיכויים והחובות נשמרים; משתנים רק מפתחות הקבוצה, מספור המפגשים,
 *    מועדי תשלום שטרם שולמו, ותאריך הסיום. מחיר שסוכם אינו משתנה (המחיר החודשי = מחיר קבוצת 4 מפגשים).
 *  - תשלום שהתקבל נשאר שולם ומשויך לקבוצה המקבילה (חיוב חודשי 1/2/3 -> קבוצה 1/2/3). אין יצירת חיוב חדש.
 *  - המרה אוטומטית רק כשהיא חד-משמעית: מחיר חודשי קבוע, שלושה חיובים בלי מצב לא ידוע ובלי החזרים, בלי זכויות לשעה
 *    חלופית פתוחות, ועד 12 מפגשים זכאים (פחות מ-12 = השלמה בסוף התקופה, אם המועדים פנויים). כל מקרה אחר מסומן לבדיקה
 *    ידנית בלי שינוי נתונים (למשל 13 מפגשים: המרה הייתה גורעת מפגש שהלקוח כבר זכאי לו).
 *  - dry-run מחזיר את המצב לפני ואחרי לכל משמרת, בלי לכתוב דבר. ההחלה טרנזקציונית לכל משמרת (נעילת שורה + נעילת חדר)
 *    ואידמפוטנטית: משמרת שכבר הומרה מדולגת.
 */

export type ConversionOutcome = "CONVERT" | "MANUAL_REVIEW" | "SKIP";

export interface ConversionReport {
  shiftId: string;
  userId: string;
  outcome: ConversionOutcome;
  reasons: string[];
  before: { model: string; status: string; startDate: string; endDate: string; liveSessions: number; pastSessions: number; charges: { month: string; status: string; amountAgorot: number; dueDate: string | null }[] };
  after: { endDate: string; sessions: { number: number; date: string; group: string }[]; extensionDates: string[]; groups: { key: string; fromMonth: string; status: string; amountAgorot: number; dueDate: string | null }[] } | null;
}

async function analyse(db: PrismaClient, shiftId: string, now: Date): Promise<ConversionReport & { _extension?: Awaited<ReturnType<typeof planSessions12>> }> {
  const shift = await db.shift.findUniqueOrThrow({ where: { id: shiftId }, include: { occurrences: true, charges: true, room: true } });
  const live = shift.occurrences.filter((o) => o.status === "SCHEDULED").sort((a, b) => a.date.localeCompare(b.date));
  const charges = [...shift.charges].sort((a, b) => a.month.localeCompare(b.month));
  const before = {
    model: shift.sessionModel,
    status: shift.status,
    startDate: shift.startDate,
    endDate: shift.endDate,
    liveSessions: live.length,
    pastSessions: live.filter((o) => o.startTime.getTime() <= now.getTime()).length,
    charges: charges.map((c) => ({ month: c.month, status: c.status, amountAgorot: c.amountAgorot, dueDate: c.dueDate })),
  };
  const base = { shiftId, userId: shift.userId, before };
  if (shift.sessionModel === SESSIONS_MODEL) return { ...base, outcome: "SKIP", reasons: ["already_converted"], after: null };
  if (shift.status === "CANCELLED" || shift.status === "ENDED") return { ...base, outcome: "SKIP", reasons: [`closed_${shift.status.toLowerCase()}`], after: null };

  const reasons: string[] = [];
  if (shift.monthlyPriceAgorot <= 0) reasons.push("legacy_per_occurrence_pricing");
  if (charges.length !== 3) reasons.push(`charges_count_${charges.length}`);
  if (charges.some((c) => c.status === "UNKNOWN")) reasons.push("charge_status_unknown");
  if (charges.some((c) => c.refundedAgorot > 0)) reasons.push("charge_partially_refunded");
  if (charges.some((c) => c.status !== "WAIVED" && c.amountAgorot !== shift.monthlyPriceAgorot)) reasons.push("charge_amount_differs_from_agreed_price");
  if (shift.occurrences.some((o) => o.makeupStatus !== null)) reasons.push("open_or_used_makeup_rights");
  if (shift.occurrences.some((o) => o.refundedAgorot > 0)) reasons.push("occurrence_refunds");
  if (live.length > SESSIONS_TOTAL) reasons.push(`more_than_12_sessions_${live.length}`);
  if (live.length === 0) reasons.push("no_live_sessions");

  let extension: Awaited<ReturnType<typeof planSessions12>> | undefined;
  if (reasons.length === 0 && live.length < SESSIONS_TOTAL) {
    try {
      extension = await planSessions12({ userId: shift.userId, roomKey: shift.room.key, weekday: shift.weekday, windowId: shift.windowId, from: addDays(live[live.length - 1].date, 1), count: SESSIONS_TOTAL - live.length, firstNumber: live.length + 1, allowInactiveWindow: true, priceOverrideAgorot: shift.monthlyPriceAgorot }, db);
      if (extension.conflicts.length > 0) reasons.push("extension_outside_opening_hours");
      else if ((await findRoomConflicts(db, shift.room.key, extension.occurrences, now)).length > 0) reasons.push("extension_slots_taken");
    } catch {
      reasons.push("extension_not_plannable");
    }
  }
  if (reasons.length > 0) return { ...base, outcome: "MANUAL_REVIEW", reasons, after: null };

  const extDates = extension?.occurrences.filter((o) => o.sessionNumber !== undefined).map((o) => o.date) ?? [];
  const dates = [...live.map((o) => o.date), ...extDates];
  const sessions = dates.map((date, i) => ({ number: i + 1, date, group: groupKey(Math.ceil((i + 1) / SESSIONS_PER_PAYMENT)) }));
  const groups = charges.map((c, i) => {
    const key = groupKey(i + 1);
    const first = sessions.find((s) => s.group === key)?.date ?? null;
    const unpaid = c.status === "PENDING" || c.status === "FAILED";
    return { key, fromMonth: c.month, status: c.status, amountAgorot: c.amountAgorot, dueDate: i > 0 && unpaid ? first : c.dueDate };
  });
  return { ...base, outcome: "CONVERT", reasons: extDates.length ? [`extended_by_${extDates.length}`] : [], after: { endDate: dates[dates.length - 1], sessions, extensionDates: extDates, groups }, _extension: extension };
}

/**
 * מריץ dry-run (ברירת מחדל) או המרה בפועל (apply=true, דורש מזהה מנהל לתיעוד). מחזיר דוח לכל משמרת.
 * בהחלה: משמרת שסומנה לבדיקה ידנית מקבלת רק הערת תיעוד (conversionNote), בלי שינוי בנתונים העסקיים.
 */
export async function convertLegacyShifts(params: { apply?: boolean; adminId?: string; shiftIds?: string[]; now?: Date; db?: PrismaClient } = {}): Promise<ConversionReport[]> {
  const { apply = false, adminId, now = new Date(), db = defaultDb } = params;
  if (apply && !adminId) throw new Error("apply requires adminId");
  const shifts = await db.shift.findMany({ where: { ...(params.shiftIds ? { id: { in: params.shiftIds } } : {}) }, select: { id: true }, orderBy: { createdAt: "asc" } });
  const reports: ConversionReport[] = [];
  for (const { id } of shifts) {
    const analysed = await analyse(db, id, now);
    const { _extension, ...report } = analysed;
    if (apply && report.outcome === "MANUAL_REVIEW") {
      await db.shift.updateMany({ where: { id, sessionModel: { not: SESSIONS_MODEL } }, data: { conversionNote: `MANUAL_REVIEW: ${report.reasons.join(", ")}`.slice(0, 500) } });
      await writeAudit(db, { action: "shift.conversion_manual_review", adminId, userId: report.userId, entityType: "Shift", entityId: id, outcome: "rejected", reason: report.reasons.join(",").slice(0, 300) });
    }
    if (apply && report.outcome === "CONVERT" && report.after) {
      const after = report.after;
      const shiftRow = await db.shift.findUniqueOrThrow({ where: { id }, include: { room: true } });
      await db.$transaction(async (tx) => {
        await lockRoomZone(tx, shiftRow.room.key);
        await tx.$queryRaw`SELECT id FROM "Shift" WHERE id = ${id} FOR UPDATE`;
        const fresh = await tx.shift.findUniqueOrThrow({ where: { id } });
        if (fresh.sessionModel === SESSIONS_MODEL) return; // ריצה מקבילה/חוזרת: כבר הומרה
        // חיובים: שינוי מפתח החודש למפתח הקבוצה (קודם למפתח זמני, כדי לא להתנגש באילוץ הייחודיות)
        const charges = await tx.shiftCharge.findMany({ where: { shiftId: id }, orderBy: { month: "asc" } });
        for (const c of charges) await tx.shiftCharge.update({ where: { id: c.id }, data: { month: `tmp-${c.id}` } });
        for (let i = 0; i < charges.length; i++) {
          const g = after.groups[i];
          await tx.shiftCharge.update({ where: { id: charges[i].id }, data: { month: g.key, dueDate: g.dueDate, note: charges[i].note ?? `converted_from:${charges[i].month}` } });
        }
        // השלמת מפגשים בסוף התקופה (אם יש פחות מ-12), תחת נעילת החדר ובבדיקת התנגשויות
        if (_extension) {
          if ((await findRoomConflicts(tx, shiftRow.room.key, _extension.occurrences, now)).length > 0) throw new Error("extension_slots_taken");
          for (const occ of _extension.occurrences) {
            if (occ.skipReason) {
              await tx.shiftOccurrence.create({ data: { shiftId: id, date: occ.date, month: occ.month, startTime: occ.startTime, endTime: occ.endTime, priceAgorot: 0, status: "SKIPPED_CLOSED_DAY", statusNote: occ.skipReason } });
              continue;
            }
            const appointment = await tx.appointment.create({ data: { userId: shiftRow.userId, roomId: shiftRow.roomId, startTime: occ.startTime, endTime: occ.endTime, status: "CONFIRMED", source: "SHIFT", notes: "משמרת: השלמה במעבר למודל 12 מפגשים" } });
            // תאריך שכבר יש לו שורת מפגש שבוטל נשאר עם אותה שורה (ההיסטוריה נשמרת בהערה), כמו בשינוי משמרת
            const existing = await tx.shiftOccurrence.findUnique({ where: { shiftId_date: { shiftId: id, date: occ.date } } });
            const data = { month: occ.month, startTime: occ.startTime, endTime: occ.endTime, priceAgorot: occ.priceAgorot, appointmentId: appointment.id, status: "SCHEDULED" as const, statusNote: existing ? `conversion_extension (was:${existing.status})` : "conversion_extension" };
            if (existing) await tx.shiftOccurrence.update({ where: { id: existing.id }, data });
            else await tx.shiftOccurrence.create({ data: { shiftId: id, date: occ.date, ...data } });
          }
        }
        await tx.shift.update({ where: { id }, data: { sessionModel: SESSIONS_MODEL, sessionsTotal: SESSIONS_TOTAL, convertedAt: now, conversionNote: `converted${after.extensionDates.length ? ` +${after.extensionDates.length}` : ""}` } });
        // מספור, קבוצות ומועדי תשלום שטרם שולמו — לפי המפגשים הזכאים בפועל (אותו מנגנון כמו בכל שינוי)
        await rebalanceSessions12(tx, id);
        await writeAudit(tx, { action: "shift.converted_to_sessions12", adminId, userId: fresh.userId, entityType: "Shift", entityId: id, outcome: "ok", before: { endDate: fresh.endDate, model: fresh.sessionModel }, after: { endDate: after.endDate, extended: after.extensionDates.length } });
      });
    }
    reports.push(report);
  }
  return reports;
}

/** סיכום טקסטואלי קצר ל-dry-run (ללא פרטי לקוח: מזהים פנימיים בלבד) */
export function conversionSummary(reports: ConversionReport[]) {
  const by = (o: ConversionOutcome) => reports.filter((r) => r.outcome === o).length;
  return { total: reports.length, convert: by("CONVERT"), manualReview: by("MANUAL_REVIEW"), skip: by("SKIP") };
}
