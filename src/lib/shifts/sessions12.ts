import { msg } from "@/lib/booking-messages";
import type { Prisma, PrismaClient, RoomKey } from "@/generated/prisma/client";
import { prisma as defaultDb } from "@/lib/prisma";
import { createAppointment, lockRoomZone } from "@/lib/booking";
import { BookingError } from "@/lib/booking-error";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { writeAudit } from "@/lib/finance/audit";
import { addDays, weekdayOf } from "@/lib/shifts/calendar";
import { ShiftError, type ShiftConflict } from "@/lib/shifts/errors";
import { SESSIONS_PER_PAYMENT, PAYMENTS_COUNT, SESSIONS_TOTAL } from "@/lib/shifts/sessions-model";
import type { ShiftWindowDef } from "@/lib/shifts/windows";

/**
 * חיבור מודל 12 המפגשים (sessions-model.ts) לססיות הפעילות. המבנה הקיים נשמר: כל מפגש הוא ShiftOccurrence עם Appointment
 * מאושר (source = SHIFT), ולכן מנגנון הזמינות וההתנגשויות הקיים חל עליו כמות שהוא. ההבדלים מהמודל הישן:
 *  - מפגש זכאי מקבל sessionNumber 1..12, וקבוצת התשלום שלו היא occurrence.month = S1/S2/S3 (4 מפגשים לכל קבוצה).
 *  - שלושה ShiftCharge (month = S1..S3) במחיר קבוע לקבוצה. הראשון בעת האישור; השני והשלישי במועד המפגש הראשון בקבוצתם.
 *  - חג/סגירה: המועד נדחה (SKIPPED_CLOSED_DAY, ללא זיכוי), ונוסף מפגש בסוף הססיה. מועדי התשלום שטרם שולמו זזים בהתאם.
 *  - היעדרות לקוח = מפגש שנוצל. היעדרות מוצדקת (חריג מנהל) או ביטול ע"י הקפסולה = מפגש חלופי שמתאם מנהל.
 */

export const SESSIONS_MODEL = "SESSIONS_12";
export const groupKey = (index: number) => `S${index}`;
export const isGroupKey = (key: string) => /^S[1-9]$/.test(key);

type Tx = Prisma.TransactionClient;
type Db = PrismaClient;

export interface Sessions12Planned {
  date: string;
  month: string;
  startTime: Date;
  endTime: Date;
  priceAgorot: number;
  sessionNumber?: number;
  skipReason?: string;
}

/** מחיר מפגש בודד (מידע בלבד, להחזר חלקי מאושר): מחיר הקבוצה ÷ 4 */
export const sessionPriceAgorot = (groupPriceAgorot: number) => Math.round(groupPriceAgorot / SESSIONS_PER_PAYMENT);

/**
 * תכנון N מפגשים זכאים (ברירת מחדל 12) מתאריך נתון ביום השבוע הקבוע, על בסיס planOccurrences הקיים (שעות פעילות, מסלול,
 * חגים/סגירות). מועד סגור במפורש = נדחה (skipReason) ואינו נספר; הסריקה ממשיכה עד שנאספו N מפגשים. התנגשויות שעות
 * פעילות רלוונטיות רק לטווח שנבחר.
 */
export async function planSessions12(
  input: { userId: string; roomKey: RoomKey; weekday: number; windowId: string; from: string; count?: number; firstNumber?: number; allowInactiveWindow?: boolean; priceOverrideAgorot?: number },
  db: Db = defaultDb
): Promise<{ occurrences: Sessions12Planned[]; conflicts: ShiftConflict[]; window: ShiftWindowDef; endDate: string }> {
  const count = input.count ?? SESSIONS_TOTAL;
  const firstNumber = input.firstNumber ?? 1;
  // ייבוא דינמי: schedule.ts מייבא את הקובץ הזה, ולכן אין ייבוא מעגלי בזמן טעינה
  const { planOccurrences } = await import("@/lib/shifts/schedule");
  const scan = await planOccurrences(
    {
      userId: input.userId,
      roomKey: input.roomKey,
      weekday: input.weekday,
      windowId: input.windowId,
      from: input.from,
      to: addDays(input.from, 7 * (count + 24)),
      startDate: input.from,
      allowInactiveWindow: input.allowInactiveWindow,
      priceOverrideAgorot: input.priceOverrideAgorot,
    },
    db
  );
  const groupPrice = input.priceOverrideAgorot ?? scan.window.monthlyPriceAgorot;
  const out: Sessions12Planned[] = [];
  let taken = 0;
  for (const occ of scan.occurrences) {
    if (taken === count) break;
    if (occ.skipReason) {
      out.push({ ...occ, month: groupKey(Math.min(PAYMENTS_COUNT, Math.floor((firstNumber - 1 + taken) / SESSIONS_PER_PAYMENT) + 1)), priceAgorot: 0 });
      continue;
    }
    const n = firstNumber + taken;
    out.push({ ...occ, sessionNumber: n, month: groupKey(Math.min(PAYMENTS_COUNT, Math.ceil(n / SESSIONS_PER_PAYMENT))), priceAgorot: sessionPriceAgorot(groupPrice) });
    taken++;
  }
  if (taken < count) throw new ShiftError(msg("SESSION_NOT_ENOUGH_SLOTS"), "INVALID");
  const last = out.filter((o) => o.sessionNumber !== undefined).at(-1)!.date;
  const conflicts = scan.conflicts.filter((c) => c.date <= last);
  return { occurrences: out, conflicts, window: { ...scan.window, monthlyPriceAgorot: groupPrice }, endDate: last };
}

/**
 * מסדר מחדש את מספור המפגשים, הקבוצות ומועדי התשלום שטרם שולמו לפי המפגשים הזכאים בפועל (SCHEDULED), לפי תאריך.
 * קורא אחרי כל דחייה/הארכה/ביטול/מפגש חלופי. אינו משנה סכומים ואינו נוגע בתשלום ששולם/אופס. אידמפוטנטי.
 */
export async function rebalanceSessions12(tx: Tx, shiftId: string) {
  const live = await tx.shiftOccurrence.findMany({ where: { shiftId, status: "SCHEDULED" }, orderBy: [{ date: "asc" }] });
  for (let i = 0; i < live.length; i++) {
    const n = i + 1;
    const month = groupKey(Math.min(PAYMENTS_COUNT, Math.ceil(n / SESSIONS_PER_PAYMENT)));
    if (live[i].sessionNumber !== n || live[i].month !== month) await tx.shiftOccurrence.update({ where: { id: live[i].id }, data: { sessionNumber: n, month } });
  }
  const notLive = await tx.shiftOccurrence.findMany({ where: { shiftId, status: { not: "SCHEDULED" }, sessionNumber: { not: null } }, select: { id: true } });
  if (notLive.length) await tx.shiftOccurrence.updateMany({ where: { id: { in: notLive.map((o) => o.id) } }, data: { sessionNumber: null } });

  const charges = await tx.shiftCharge.findMany({ where: { shiftId } });
  for (let g = 1; g <= PAYMENTS_COUNT; g++) {
    const charge = charges.find((c) => c.month === groupKey(g));
    if (!charge) continue;
    const dates = live.filter((_, i) => Math.min(PAYMENTS_COUNT, Math.ceil((i + 1) / SESSIONS_PER_PAYMENT)) === g).map((o) => o.date);
    const data: Prisma.ShiftChargeUpdateInput = {};
    if (charge.occurrenceCount !== dates.length) data.occurrenceCount = dates.length;
    // התשלום הראשון נקבע באישור; תשלומים 2-3 תמיד לפני המפגש הראשון בקבוצתם (מראש). תשלום ששולם/אופס אינו משתנה
    if (g > 1 && dates[0] && (charge.status === "PENDING" || charge.status === "FAILED") && charge.dueDate !== dates[0]) data.dueDate = dates[0];
    if (Object.keys(data).length) await tx.shiftCharge.update({ where: { id: charge.id }, data });
  }
  if (live.length) await tx.shift.update({ where: { id: shiftId }, data: { endDate: live[live.length - 1].date } });
  return { liveSessions: live.length };
}

/**
 * הארכת ססיה במפגש אחד בסוף התקופה (אחרי מועד שנדחה עקב חג או בהשלמה). אין תוספת מחיר. מועדים סגורים נוספים מדולגים.
 * אם המועד הבא תפוס — לא נוצר מפגש, והמנהל מתאם מפגש חלופי (המועד הנדחה מסומן כממתין לתיאום). מחזיר את התאריך שנוסף.
 */
export async function extendSessions12(params: { shiftId: string; reason: string; adminId?: string | null; now?: Date; db?: Db; postponedOccurrenceId?: string }): Promise<{ addedDate: string | null; conflict: boolean }> {
  const { shiftId, reason, adminId = null, now = new Date(), db = defaultDb } = params;
  const shift = await db.shift.findUniqueOrThrow({ where: { id: shiftId }, include: { room: true } });
  if (shift.sessionModel !== SESSIONS_MODEL) return { addedDate: null, conflict: false };
  const live = await db.shiftOccurrence.findMany({ where: { shiftId, status: "SCHEDULED" }, orderBy: { date: "desc" }, take: 1 });
  if ((await db.shiftOccurrence.count({ where: { shiftId, status: "SCHEDULED" } })) >= shift.sessionsTotal) return { addedDate: null, conflict: false };
  const lastDate = live[0]?.date ?? shift.startDate;
  const plan = await planSessions12({ userId: shift.userId, roomKey: shift.room.key, weekday: shift.weekday, windowId: shift.windowId, from: addDays(lastDate, 1), count: 1, allowInactiveWindow: true, priceOverrideAgorot: shift.monthlyPriceAgorot }, db);
  const flagOwed = async (why: string) => {
    if (params.postponedOccurrenceId) await db.shiftOccurrence.update({ where: { id: params.postponedOccurrenceId }, data: { makeupStatus: "OWED", makeupNote: why, makeupUpdatedAt: now } });
    await writeAudit(db, { action: "shift.extension_needs_manual", adminId, userId: shift.userId, entityType: "Shift", entityId: shiftId, outcome: "rejected", reason: why });
    return { addedDate: null, conflict: true };
  };
  if (plan.conflicts.length > 0) return flagOwed("extension_outside_opening_hours");
  const { findRoomConflicts } = await import("@/lib/shifts/schedule");
  try {
    const added = await db.$transaction(async (tx) => {
      await lockRoomZone(tx, shift.room.key);
      const conflicts = await findRoomConflicts(tx, shift.room.key, plan.occurrences, now);
      if (conflicts.length > 0) return null;
      for (const occ of plan.occurrences) {
        const existing = await tx.shiftOccurrence.findUnique({ where: { shiftId_date: { shiftId, date: occ.date } } });
        if (existing && (existing.status === "SCHEDULED" || existing.status === "SKIPPED_CLOSED_DAY")) return null;
        if (occ.skipReason) {
          await tx.shiftOccurrence.create({ data: { shiftId, date: occ.date, month: occ.month, startTime: occ.startTime, endTime: occ.endTime, priceAgorot: 0, status: "SKIPPED_CLOSED_DAY", statusNote: occ.skipReason } });
          continue;
        }
        const appointment = await tx.appointment.create({ data: { userId: shift.userId, roomId: shift.roomId, startTime: occ.startTime, endTime: occ.endTime, status: "CONFIRMED", source: "SHIFT", notes: "ססיה: הארכה עקב מועד שנדחה" } });
        const data = { month: occ.month, startTime: occ.startTime, endTime: occ.endTime, priceAgorot: occ.priceAgorot, appointmentId: appointment.id, status: "SCHEDULED" as const, statusNote: `extension:${reason}` };
        if (existing) await tx.shiftOccurrence.update({ where: { id: existing.id }, data });
        else await tx.shiftOccurrence.create({ data: { shiftId, date: occ.date, ...data } });
      }
      await rebalanceSessions12(tx, shiftId);
      await writeAudit(tx, { action: "shift.extended", adminId, userId: shift.userId, entityType: "Shift", entityId: shiftId, outcome: "ok", reason, after: { addedDate: plan.endDate } });
      return plan.endDate;
    });
    return added ? { addedDate: added, conflict: false } : flagOwed("extension_slot_taken");
  } catch (err) {
    if (err instanceof ShiftError) return flagOwed("extension_failed");
    throw err;
  }
}

async function assertAdminUser(db: Db, adminId: string) {
  const u = await db.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (u?.role !== "ADMIN") throw new ShiftError("פעולה למנהל בלבד", "FORBIDDEN");
}

async function loadSessionOccurrence(db: Db, occurrenceId: string) {
  const occ = await db.shiftOccurrence.findUnique({ where: { id: occurrenceId }, include: { shift: true } });
  if (!occ) throw new ShiftError("המפגש לא נמצא", "NOT_FOUND");
  if (occ.shift.sessionModel !== SESSIONS_MODEL) throw new ShiftError("הפעולה זמינה לססיות במודל 12 המפגשים בלבד", "INVALID");
  return occ;
}

export type Attendance = "ATTENDED" | "ABSENT" | "ABSENT_EXCUSED";

/**
 * תיעוד נוכחות במפגש שהתקיים: הגיע / היעדרות (נחשב כמפגש שנוצל) / היעדרות מוצדקת (חריג מנהל, סיבה חובה): המפגש אינו
 * נחשב, ההזמנה שלו נשארת בהיסטוריה, והלקוח זכאי למפגש חלופי שמתאם מנהל. אין שינוי בתשלומים.
 */
export async function recordSessionAttendance(params: { occurrenceId: string; adminId: string; attendance: unknown; note?: unknown; now?: Date; db?: Db }) {
  const { occurrenceId, adminId, now = new Date(), db = defaultDb } = params;
  await assertAdminUser(db, adminId);
  if (params.attendance !== "ATTENDED" && params.attendance !== "ABSENT" && params.attendance !== "ABSENT_EXCUSED") throw new ShiftError("סטטוס נוכחות לא תקין", "INVALID");
  const attendance = params.attendance as Attendance;
  const note = typeof params.note === "string" ? params.note.trim().slice(0, 300) : "";
  if (attendance === "ABSENT_EXCUSED" && note.length < 3) throw new ShiftError("יש לתעד סיבה לחריג", "INVALID");
  const occ = await loadSessionOccurrence(db, occurrenceId);
  if (occ.status !== "SCHEDULED") throw new ShiftError("המפגש אינו פעיל", "CONFLICT");
  if (occ.startTime.getTime() > now.getTime()) throw new ShiftError("ניתן לתעד נוכחות רק אחרי תחילת המפגש", "INVALID");
  return db.$transaction(async (tx) => {
    if (attendance === "ABSENT_EXCUSED") {
      await tx.shiftOccurrence.update({ where: { id: occ.id }, data: { attendance, attendanceAt: now, attendanceById: adminId, status: "CANCELLED", statusNote: "absence_excused", makeupStatus: "OWED", makeupNote: note, makeupUpdatedAt: now, makeupUpdatedById: adminId } });
      await rebalanceSessions12(tx, occ.shiftId);
    } else {
      await tx.shiftOccurrence.update({ where: { id: occ.id }, data: { attendance, attendanceAt: now, attendanceById: adminId } });
    }
    await writeAudit(tx, { action: "shift_session.attendance", adminId, userId: occ.shift.userId, entityType: "ShiftOccurrence", entityId: occ.id, outcome: "ok", reason: note || attendance, after: { attendance } });
    return { occurrenceId: occ.id, attendance };
  });
}

/** ביטול מפגש ע"י הקפסולה (תקלה/צורך תפעולי): החדר מתפנה, המפגש אינו נחשב, ומתואם מפגש חלופי. סיבה חובה */
export async function cancelSessionByCapsule(params: { occurrenceId: string; adminId: string; reason: unknown; now?: Date; db?: Db }) {
  const { occurrenceId, adminId, now = new Date(), db = defaultDb } = params;
  await assertAdminUser(db, adminId);
  const reason = typeof params.reason === "string" ? params.reason.trim().slice(0, 300) : "";
  if (reason.length < 3) throw new ShiftError("יש לתעד את סיבת הביטול", "INVALID");
  const occ = await loadSessionOccurrence(db, occurrenceId);
  if (occ.status !== "SCHEDULED") throw new ShiftError("המפגש אינו פעיל", "CONFLICT");
  return db.$transaction(async (tx) => {
    const { count } = await tx.shiftOccurrence.updateMany({ where: { id: occ.id, status: "SCHEDULED" }, data: { status: "CANCELLED", statusNote: "capsule_cancel", makeupStatus: "OWED", makeupNote: reason, makeupUpdatedAt: now, makeupUpdatedById: adminId } });
    if (count !== 1) throw new ShiftError("המפגש כבר עודכן", "CONFLICT");
    if (occ.appointmentId) await tx.appointment.updateMany({ where: { id: occ.appointmentId, status: "CONFIRMED" }, data: { status: "CANCELLED", cancelledByCapsule: true, cancellationReason: reason, cancelledById: adminId } });
    await rebalanceSessions12(tx, occ.shiftId);
    await writeAudit(tx, { action: "shift_session.cancelled_by_capsule", adminId, userId: occ.shift.userId, entityType: "ShiftOccurrence", entityId: occ.id, outcome: "ok", reason });
    return { occurrenceId: occ.id, replacementOwed: true };
  });
}

/**
 * תיאום מפגש חלופי (במקום מפגש שבוטל ע"י הקפסולה או היעדרות מוצדקת): חדר פנוי במועד שנבחר, בבדיקת התנגשויות של
 * createAppointment. המפגש החלופי נספר כמפגש זכאי (12 בסך הכול), ללא תוספת מחיר. פעם אחת לכל מפגש שבוטל.
 */
export async function scheduleReplacementSession(params: { occurrenceId: string; adminId: string; roomKey: RoomKey; startTime: Date; endTime: Date; now?: Date; db?: Db }) {
  const { occurrenceId, adminId, roomKey, startTime, endTime, now = new Date(), db = defaultDb } = params;
  await assertAdminUser(db, adminId);
  const occ = await loadSessionOccurrence(db, occurrenceId);
  if (occ.status !== "CANCELLED" || occ.makeupStatus !== "OWED") throw new ShiftError("אין מפגש חלופי לתיאום עבור מפגש זה", "CONFLICT");
  const date = jerusalemTodayIso(startTime);
  if (weekdayOf(date) === 6) throw new ShiftError("המתחם סגור בשבת", "INVALID");
  if (await db.shiftOccurrence.findUnique({ where: { shiftId_date: { shiftId: occ.shiftId, date } } })) throw new ShiftError("כבר קיים מפגש של הססיה בתאריך זה", "CONFLICT");
  const appointment = await createAppointment({ userId: occ.shift.userId, roomKey, startTime, endTime, notes: "ססיה: מפגש חלופי", source: "ADMIN" }).catch((err) => {
    throw err instanceof BookingError ? new ShiftError(err.message, "CONFLICT") : err;
  });
  try {
    return await db.$transaction(async (tx) => {
      const { count } = await tx.shiftOccurrence.updateMany({ where: { id: occ.id, makeupStatus: "OWED" }, data: { makeupStatus: "ARRANGED", makeupUpdatedAt: now, makeupUpdatedById: adminId } });
      if (count !== 1) throw new ShiftError("המפגש החלופי כבר תואם", "CONFLICT");
      const replacement = await tx.shiftOccurrence.create({ data: { shiftId: occ.shiftId, date, month: occ.month, startTime, endTime, priceAgorot: occ.priceAgorot, appointmentId: appointment.id, kind: "REPLACEMENT", statusNote: `replacement_for:${occ.id}` } });
      await tx.appointment.update({ where: { id: appointment.id }, data: { paymentStatus: "PAID" } });
      await rebalanceSessions12(tx, occ.shiftId);
      await writeAudit(tx, { action: "shift_session.replacement_scheduled", adminId, userId: occ.shift.userId, entityType: "ShiftOccurrence", entityId: replacement.id, outcome: "ok", after: { replacesOccurrenceId: occ.id, date, roomKey } });
      return { occurrenceId: replacement.id, appointmentId: appointment.id, date };
    });
  } catch (err) {
    await db.appointment.update({ where: { id: appointment.id }, data: { status: "CANCELLED" } });
    throw err;
  }
}

/** תצוגה: ספירת מפגשים, מועדים, קבוצות תשלום ותשלום הבא, למנהל וללקוח */
export interface Sessions12View {
  total: number;
  used: number;
  remaining: number;
  replacementsOwed: number;
  upcoming: { occurrenceId: string; number: number | null; date: string; startTime: string; endTime: string; kind: string }[];
  postponed: { date: string; reason: string | null }[];
  /** מפגשים זכאים שכבר התחילו (לתיעוד נוכחות) */
  past: { occurrenceId: string; number: number | null; date: string; attendance: string | null }[];
  /** מפגשים שבוטלו ע"י הקפסולה / היעדרות מוצדקת / הארכה שלא התאפשרה — ממתינים לתיאום מפגש חלופי */
  owed: { occurrenceId: string; date: string; note: string | null }[];
  endDate: string;
  groups: { key: string; index: number; dueDate: string | null; amountAgorot: number; status: string; sessionDates: string[]; chargeId: string }[];
  nextPayment: { key: string; dueDate: string | null; amountAgorot: number } | null;
}

type OccLike = { id: string; date: string; startTime: Date; endTime: Date; status: string; sessionNumber: number | null; kind: string; attendance: string | null; statusNote: string | null; month: string; makeupStatus: string | null; makeupNote?: string | null };
type ChargeLike = { id: string; month: string; dueDate: string | null; amountAgorot: number; status: string };

export function sessions12ViewOf(shift: { endDate: string; sessionsTotal: number; status: string }, occurrences: OccLike[], charges: ChargeLike[], now: Date): Sessions12View {
  const live = occurrences.filter((o) => o.status === "SCHEDULED").sort((a, b) => a.date.localeCompare(b.date));
  // נוצל = מפגש זכאי שמועדו התחיל (התקיים או היעדרות שאינה מוצדקת)
  const used = live.filter((o) => o.startTime.getTime() <= now.getTime()).length;
  const groups = [1, 2, 3].map((g) => {
    const c = charges.find((x) => x.month === groupKey(g));
    return { key: groupKey(g), index: g, dueDate: c?.dueDate ?? null, amountAgorot: c?.amountAgorot ?? 0, status: c?.status ?? "MISSING", sessionDates: live.filter((o) => o.month === groupKey(g)).map((o) => o.date), chargeId: c?.id ?? "" };
  });
  const next = shift.status === "ACTIVE" || shift.status === "SUSPENDED" ? groups.find((g) => g.status !== "PAID" && g.status !== "WAIVED") : undefined;
  return {
    total: shift.sessionsTotal,
    used,
    remaining: Math.max(0, shift.sessionsTotal - used),
    replacementsOwed: occurrences.filter((o) => o.makeupStatus === "OWED").length,
    upcoming: live
      .filter((o) => o.endTime.getTime() > now.getTime())
      .slice(0, 12)
      .map((o) => ({ occurrenceId: o.id, number: o.sessionNumber, date: o.date, startTime: o.startTime.toISOString(), endTime: o.endTime.toISOString(), kind: o.kind })),
    postponed: occurrences.filter((o) => o.status === "SKIPPED_CLOSED_DAY").sort((a, b) => a.date.localeCompare(b.date)).map((o) => ({ date: o.date, reason: o.statusNote })),
    past: live.filter((o) => o.startTime.getTime() <= now.getTime()).map((o) => ({ occurrenceId: o.id, number: o.sessionNumber, date: o.date, attendance: o.attendance })),
    owed: occurrences.filter((o) => o.makeupStatus === "OWED").sort((a, b) => a.date.localeCompare(b.date)).map((o) => ({ occurrenceId: o.id, date: o.date, note: o.makeupNote ?? o.statusNote })),
    endDate: shift.endDate,
    groups,
    nextPayment: next ? { key: next.key, dueDate: next.dueDate, amountAgorot: next.amountAgorot } : null,
  };
}
