import type { PrismaClient } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { lockRoomZone } from "@/lib/booking";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { msg } from "@/lib/booking-messages";
import { isUniqueViolation } from "@/lib/payments/shared";
import { writeAudit } from "@/lib/finance/audit";
import { billingDueDates, billingMonths, shiftEndDate, validateStartDate, weekdayOf, addDays as addDaysIso } from "@/lib/shifts/calendar";
import { ShiftError } from "@/lib/shifts/errors";
import { grantMakeupCredits } from "@/lib/shifts/maintenance";
import { MAX_OPEN_SHIFTS_PER_USER } from "@/lib/shifts/policy";
import { assertShiftEligible, buildPlan, findRoomConflicts, planOccurrences, shiftWeekdayForStart, type PlanInput, type PlannedOccurrence } from "@/lib/shifts/schedule";
import { SESSIONS_MODEL } from "@/lib/shifts/sessions12";
import type { ShiftWindowDef } from "@/lib/shifts/windows";

/**
 * לבדיקות בלבד (אינו מיובא מקוד האתר): יוצר משמרות כפי שנוצרו בהסדר התשלומים הקודם (שלוש שורות תשלום ידני, בלי עסקת Grow),
 * כדי לוודא שמשמרות כאלה שכבר קיימות במסד ממשיכות לעבוד. האתר עצמו יוצר משמרת רק דרך רכישה (purchase.ts).
 */

async function planForFixture(input: PlanInput, legacyModel: boolean, db: PrismaClient) {
  const today = jerusalemTodayIso(input.now ?? new Date());
  if (!legacyModel) {
    const plan = await buildPlan(input, db);
    // בהסדר הקודם: תשלום ראשון באישור, השני והשלישי במועד המפגש הראשון בקבוצתם
    const months = plan.groups.map((g, i) => ({ ...g, dueDate: i === 0 ? today : plan.occurrences.find((o) => !o.skipReason && o.month === g.month)!.date }));
    return { ...plan, months, firstChargeAgorot: plan.monthlyPriceAgorot };
  }
  const startError = validateStartDate(input.startDate, today);
  if (startError) throw new ShiftError(startError, "INVALID");
  const legacy = await planOccurrences({ ...input, from: input.startDate, to: shiftEndDate(input.startDate), startDate: input.startDate }, db);
  return { ...summarize(legacy.occurrences, input.startDate, legacy.window, today), conflicts: legacy.conflicts };
}

function summarize(occurrences: PlannedOccurrence[], startDate: string, window: ShiftWindowDef, todayIso: string) {
  const live = occurrences.filter((o) => !o.skipReason);
  // החיוב הראשון בעת אישור ההזמנה (היום), גם כשתאריך ההתחלה עתידי; השני והשלישי חודש וחודשיים אחרי תאריך ההתחלה
  const dueDates = [todayIso, ...billingDueDates(startDate).slice(1)];
  // שלושה חיובים בדיוק, כל אחד במחיר החודשי הקבוע (אין חישוב יחסי לחודש ראשון או אחרון)
  const months = billingMonths(startDate).map((month, index) => ({
    month,
    dueDate: dueDates[index],
    count: live.filter((o) => o.month === month).length,
    amountAgorot: window.monthlyPriceAgorot,
    isFirst: index === 0,
  }));
  return {
    occurrences,
    startDate,
    endDate: shiftEndDate(startDate),
    monthlyPriceAgorot: window.monthlyPriceAgorot,
    months,
    firstChargeAgorot: window.monthlyPriceAgorot,
    totalAgorot: window.monthlyPriceAgorot * months.length,
  };
}

export type CreateShiftResult =
  | { status: "ACTIVE"; shiftId: string; firstChargeAgorot: number }
  /** משמרת ישנה (מלפני הסרת החיוב האוטומטי) שממתינה לתיעוד החיוב הראשון: מוחזרת רק בבקשה חוזרת עם אותו מפתח */
  | { status: "PENDING_REVIEW"; shiftId: string; firstChargeAgorot: number }
  | { status: "CHARGE_FAILED"; shiftId: string; failureCode?: string };

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;

function resultFor(shift: { id: string; status: string; occurrencePriceAgorot: number }, firstChargeAgorot: number, failureCode?: string): CreateShiftResult {
  if (shift.status === "ACTIVE") return { status: "ACTIVE", shiftId: shift.id, firstChargeAgorot };
  if (shift.status === "PENDING") return { status: "PENDING_REVIEW", shiftId: shift.id, firstChargeAgorot };
  return { status: "CHARGE_FAILED", shiftId: shift.id, failureCode };
}

/**
 * יוצר משמרת ע"י מנהל עבור לקוח זכאי: בדיקה ויצירה אטומית של כל המופעים תחת נעילת החדר, ושלוש שורות חיוב ממתינות.
 * אין כרטיס שמור ואין חיוב אוטומטי: כל משמרת מנוהלת בתשלום ידני, והמנהל מתעד כל תשלום שהתקבל (recordManualPayment).
 * המשמרת מאושרת מיד באישור המנהל. החיוב הראשון מועדו היום, השני והשלישי חודש וחודשיים אחרי תאריך ההתחלה.
 * אידמפוטנטי לפי clientKey (לחיצה כפולה/רענון מחזירים את אותה משמרת).
 */
export async function createLegacyShift(
  params: Omit<PlanInput, "weekday"> & { legacyModel?: boolean; weekday?: number; clientKey: string; createdById: string; renewedFromShiftId?: string; db?: PrismaClient }
): Promise<CreateShiftResult> {
  const { userId, roomKey, windowId, startDate, clientKey, createdById, now = new Date(), db = defaultDb } = params;
  const weekday = shiftWeekdayForStart(startDate, params.weekday);

  await assertShiftEligible(userId, db);
  // משמרת נקבעת בתיאום עם מנהל בלבד: לקוח אינו רשאי ליצור אותה בעצמו (נבדק מול המסד, לא מול הבקשה)
  const actor = await db.user.findUnique({ where: { id: createdById }, select: { role: true } });
  if (actor?.role !== "ADMIN") throw new ShiftError(msg("SESSION_ADMIN_ONLY"), "FORBIDDEN");
  if (!CLIENT_KEY.test(clientKey)) throw new ShiftError(msg("BAD_REQUEST"), "INVALID");
  const idempotencyKey = `shift:${userId}:${clientKey}`;

  const replay = await db.shift.findUnique({ where: { idempotencyKey }, include: { charges: true } });
  if (replay) {
    const first = replay.charges.find((c) => c.isFirst);
    return resultFor(replay, first?.amountAgorot ?? 0, first?.failureCode ?? undefined);
  }

  const openShifts = await db.shift.count({ where: { userId, status: { in: ["PENDING", "ACTIVE", "SUSPENDED"] } } });
  if (openShifts >= MAX_OPEN_SHIFTS_PER_USER) throw new ShiftError(msg("SESSION_LIMIT", { max: MAX_OPEN_SHIFTS_PER_USER }), "CONFLICT");

  const legacyModel = params.legacyModel === true;
  const plan = await planForFixture({ userId, roomKey, weekday, windowId, startDate, now }, legacyModel, db);
  if (plan.conflicts.length > 0) throw new ShiftError(msg("SESSION_CONFLICTS"), "CONFLICT", { conflicts: plan.conflicts });

  const room = await db.room.findUniqueOrThrow({ where: { key: roomKey } });
  let shiftId: string;
  let replayed = false;
  try {
    shiftId = await db.$transaction(async (tx) => {
      // אותה נעילה בדיוק כמו createAppointment/החזקות: חדרים מתנגשים חולקים אזור, ולכן הבדיקה והיצירה מסודרות בטור
      await lockRoomZone(tx, roomKey);
      // בקשה מקבילה עם אותו מפתח (לחיצה כפולה) שהקדימה אותנו: זו אותה בקשה, לא התנגשות
      const earlier = await tx.shift.findUnique({ where: { idempotencyKey }, select: { id: true } });
      if (earlier) {
        replayed = true;
        return earlier.id;
      }
      const conflicts = await findRoomConflicts(tx, roomKey, plan.occurrences, now);
      if (conflicts.length > 0) throw new ShiftError(msg("SESSION_ROOM_TAKEN"), "CONFLICT", { conflicts });

      const shift = await tx.shift.create({
        data: {
          userId,
          roomId: room.id,
          weekday,
          windowId,
          startDate,
          endDate: plan.endDate,
          status: "ACTIVE",
          occurrencePriceAgorot: Math.round(plan.monthlyPriceAgorot / 4),
          monthlyPriceAgorot: plan.monthlyPriceAgorot,
          sessionModel: legacyModel ? "MONTHS_3" : SESSIONS_MODEL,
          sessionsTotal: 12,
          renewedFromShiftId: params.renewedFromShiftId ?? null,
          idempotencyKey,
          createdById,
        },
      });
      // שלושת החיובים נוצרים מראש (ממתינים), כל אחד במועדו ובסכום הקבוע: כך אין חיוב רביעי ואין חישוב מחדש בדיעבד
      for (const m of plan.months) {
        await tx.shiftCharge.create({
          data: { shiftId: shift.id, month: m.month, dueDate: m.dueDate, amountAgorot: m.amountAgorot, occurrenceCount: m.count, isFirst: m.isFirst, status: "PENDING" },
        });
      }
      for (const occ of plan.occurrences) {
        if (occ.skipReason) {
          await tx.shiftOccurrence.create({
            data: {
              shiftId: shift.id,
              date: occ.date,
              month: occ.month,
              startTime: occ.startTime,
              endTime: occ.endTime,
              priceAgorot: occ.priceAgorot,
              status: "SKIPPED_CLOSED_DAY",
              statusNote: occ.skipReason,
              // מודל ישן: זכאות לשעה חלופית. מודל 12 המפגשים: המועד נדחה והמשמרת מתארכת (בלי זיכוי)
              ...(legacyModel ? { makeupStatus: "OWED" as const } : {}),
            },
          });
          continue;
        }
        const appointment = await tx.appointment.create({
          data: { userId, roomId: room.id, startTime: occ.startTime, endTime: occ.endTime, status: "CONFIRMED", source: "SHIFT", notes: "משמרת קבועה" },
        });
        await tx.shiftOccurrence.create({
          data: { shiftId: shift.id, date: occ.date, month: occ.month, startTime: occ.startTime, endTime: occ.endTime, priceAgorot: occ.priceAgorot, appointmentId: appointment.id, sessionNumber: occ.sessionNumber ?? null },
        });
      }
      return shift.id;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // בקשה מקבילה עם אותו מפתח הקדימה אותנו
      const raced = await db.shift.findUnique({ where: { idempotencyKey }, include: { charges: true } });
      if (raced) return resultFor(raced, raced.charges.find((c) => c.isFirst)?.amountAgorot ?? 0);
    }
    throw err;
  }

  if (replayed) {
    const existing = await db.shift.findUniqueOrThrow({ where: { id: shiftId }, include: { charges: true } });
    return resultFor(existing, existing.charges.find((c) => c.isFirst)?.amountAgorot ?? 0, existing.charges.find((c) => c.isFirst)?.failureCode ?? undefined);
  }

  // המשמרת מאושרת באישור המנהל, והתשלומים מתועדים ידנית
  await writeAudit(db, { action: "shift.create_manual", adminId: createdById, userId, entityType: "Shift", entityId: shiftId, outcome: "ok", after: { monthlyPriceAgorot: plan.monthlyPriceAgorot, startDate, windowId, weekday } });
  await grantMakeupCredits(db, now, { shiftId });
  return { status: "ACTIVE", shiftId, firstChargeAgorot: plan.firstChargeAgorot };
}

// ───────────────────────────── חידוש ─────────────────────────────

/**
 * חידוש משמרת לתקופה נוספת: רק באישור מפורש של מנהל (confirm), באותו חדר/יום/משמרת, מהשבוע שאחרי סיום התקופה הנוכחית
 * (או מתאריך שהמנהל בחר), במחיר הנוכחי של המשמרת. אין חידוש אוטומטי. אידמפוטנטי לפי clientKey (כמו יצירה).
 */
export async function renewLegacyShift(params: { shiftId: string; adminId: string; clientKey: string; confirm: unknown; startDate?: string; now?: Date; db?: PrismaClient }) {
  const { shiftId, adminId, clientKey, now = new Date(), db = defaultDb } = params;
  if (params.confirm !== true) throw new ShiftError(msg("RENEW_CONFIRM_REQUIRED"), "INVALID");
  const shift = await db.shift.findUnique({ where: { id: shiftId }, include: { room: true } });
  if (!shift) throw new ShiftError(msg("SESSION_NOT_FOUND"), "NOT_FOUND");
  if (shift.status === "CANCELLED") throw new ShiftError(msg("SESSION_CANCELLED_NOT_RENEWABLE"), "CONFLICT");
  let startDate = params.startDate ?? addDaysIso(shift.endDate, 7);
  if (!params.startDate) while (weekdayOf(startDate) !== shift.weekday) startDate = addDaysIso(startDate, 1);
  return createLegacyShift({ userId: shift.userId, roomKey: shift.room.key, windowId: shift.windowId, startDate, weekday: shift.weekday, clientKey, createdById: adminId, renewedFromShiftId: shift.id, now, db });
}
