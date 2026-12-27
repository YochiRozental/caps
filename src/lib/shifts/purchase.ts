import { maxPaymentsForAmount } from "@/lib/payments/installments";
import type { Prisma, PrismaClient, RoomKey } from "@/generated/prisma/client";
import { manualPaymentFields, parseManualReceipt } from "@/lib/finance/manual-payment";
import { prisma } from "@/lib/prisma";
import { blockingAppointmentWhere, lockRoomZone } from "@/lib/booking";
import { writeAudit } from "@/lib/finance/audit";
import { CONFLICTING_ROOM_KEYS } from "@/lib/rooms";
import { jerusalemTodayIso } from "@/lib/jerusalem-time";
import { providerFor } from "@/lib/payments/provider-for";
import { recordPaymentAnomaly } from "@/lib/payments/anomalies";
import { assertOnlineShiftPaymentAllowed } from "@/lib/payments/online-scope";
import { sendOpsAlertOnce } from "@/lib/payments/ops-alerts";
import { decidePackageVerification } from "@/lib/payments/packages";
import type { PaidTransaction, PaymentProvider, VerifiedPaymentStatus } from "@/lib/payments/provider";
import { PaymentFlowError, audit, environmentOf, isUniqueViolation, lockPaymentRow, lockUserRow } from "@/lib/payments/shared";
import { addDays, weekdayOf } from "@/lib/shifts/calendar";
import { ShiftError } from "@/lib/shifts/errors";
import { assertNotAboveShown } from "@/lib/payments/shown-amount";
import { msg } from "@/lib/booking-messages";
import { SHIFT_HOLD_MINUTES, MAX_OPEN_SHIFTS_PER_USER } from "@/lib/shifts/policy";
import { assertShiftEligible, buildPlan, findRoomConflicts, shiftWeekdayForStart } from "@/lib/shifts/schedule";
import { rebalanceSessions12, SESSIONS_MODEL } from "@/lib/shifts/sessions12";
import { SESSIONS_TOTAL } from "@/lib/shifts/sessions-model";

/**
 * רכישה מקוונת של משמרת שלמה (12 מפגשים) בעסקה אחת מול Grow (Payment Link דרך Make), עם פריסה של הלקוח לעד 3 תשלומים בכרטיס
 * אשראי אצל הספק. אין חיובים חודשיים באתר, אין הוראת קבע ואין כרטיס שמור.
 *
 * מודל הנתונים (בלי טבלה חדשה): Payment אחד (purpose = SHIFT_PURCHASE) על המחיר הכולל, שמקושר למשמרת ב-Shift.purchasePaymentId.
 * שלוש שורות ה-ShiftCharge (S1..S3) נשארות כשורות פריסה פנימיות במחיר קבוע לכל קבוצה (סכומן = המחיר הכולל) וללא Payment
 * משלהן: כשהעסקה המלאה מאומתת הן מסומנות כשולמות יחד ובאותה טרנזקציה שמפעילה את המשמרת. לכן כל עסקה נספרת פעם אחת בדוחות
 * (הדוחות סופרים Payment שהצליח), ואין חוב או חיוב עתידי. גם משמרת שמנהל פותח או מחדש עבור לקוח עוברת באותו מסלול.
 *
 * מחזור חיים: startShiftPurchase יוצר משמרת PENDING עם מפגשים שמורים (Appointment בסטטוס PENDING_PAYMENT עם holdExpiresAt, כמו החזקת
 * הזמנה: אחרי הפקיעה הם אינם חוסמים גם לפני שהניקוי רץ) ובקשת תשלום אחת. finalizeShiftPayment מאמת מול הספק בצד השרת בלבד
 * (סכום מלא, בלי החזר) ורק אז מסמן את העסקה ואת שלושת החיובים כשולמים ומפעיל את המשמרת, הכול בטרנזקציה אחת תחת נעילת החדר.
 */

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,64}$/;

/** סיבות שחרור (Shift.cancelReason). רק purchase_expired ניתנת לשחזור אם התשלום מגיע באיחור והמשמרות עדיין פנויות */
export const RELEASE_EXPIRED = "purchase_expired";
export const RELEASE_CUSTOMER = "purchase_cancelled_by_customer";
export const RELEASE_UNAVAILABLE = "purchase_slots_unavailable";
/** failureCode של התשלום ששוחרר בפקיעה: ההחלטה על תשלום מאוחר מתייחסת אליו כאל "נכשל" (ניתן להפעלה אם שולם) ולא כ"בוטל" */
export const PAYMENT_HOLD_EXPIRED = "hold_expired";
const PAYMENT_CUSTOMER_CANCEL = "cancelled_by_customer";
const PAYMENT_UNAVAILABLE = "slots_unavailable";

type CreateStateProvider = PaymentProvider & {
  getCreateRequestState?(idempotencyKey: string): Promise<"none" | "pending" | "done" | "unknown">;
  findExistingPaymentRequest?(idempotencyKey: string): Promise<{ providerPaymentId: string; checkoutUrl?: string } | null>;
};

export interface StartedShiftPurchase {
  shiftId: string;
  paymentId: string;
  providerPaymentId?: string;
  checkoutUrl?: string;
  /** המחיר הכולל, שחושב בשרת מתמחור המשמרת הקיים */
  totalAgorot: number;
  sessions: number;
  maxPayments: number;
  holdExpiresAt: string;
  status: string;
  /** הוחזרה רכישה פתוחה קיימת (אותו קישור תשלום) במקום ליצור חדשה */
  resumed?: boolean;
}

export interface ShiftQuote {
  totalAgorot: number;
  sessions: number;
  maxPayments: number;
  startDate: string;
  endDate: string;
  /** תאריכי 12 המפגשים הזכאים */
  dates: string[];
  postponed: { date: string; reason: string }[];
  conflicts: { date: string; reason: string }[];
}

/** הצעת מחיר ללקוח (בלי נעילה ובלי כתיבה): תכנון 12 המפגשים הקיים + זמינות החדר. המחיר נקבע בשרת בלבד */
export async function quoteShiftPurchase(params: { userId: string; roomKey: RoomKey; windowId: string; startDate: string; now?: Date; db?: PrismaClient }): Promise<ShiftQuote> {
  const { userId, roomKey, windowId, startDate, now = new Date(), db = prisma } = params;
  await assertShiftEligible(userId, db);
  const weekday = shiftWeekdayForStart(startDate);
  const plan = await buildPlan({ userId, roomKey, weekday, windowId, startDate, now }, db);
  const roomConflicts = await findRoomConflicts(db, roomKey, plan.occurrences, now);
  return {
    totalAgorot: plan.totalAgorot,
    sessions: SESSIONS_TOTAL,
    maxPayments: maxPaymentsForAmount(plan.totalAgorot),
    startDate,
    endDate: plan.endDate,
    dates: plan.occurrences.filter((o) => !o.skipReason).map((o) => o.date),
    postponed: plan.occurrences.filter((o) => o.skipReason).map((o) => ({ date: o.date, reason: o.skipReason! })),
    conflicts: [...plan.conflicts, ...roomConflicts],
  };
}

async function assertAdminActor(adminId: string) {
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") throw new ShiftError(msg("SESSION_ADMIN_ONLY"), "FORBIDDEN");
}

// ───────────────────────────── התחלת רכישה ─────────────────────────────

export async function startShiftPurchase(params: {
  userId: string;
  roomKey: RoomKey;
  windowId: string;
  startDate: string;
  clientKey: string;
  provider: PaymentProvider;
  /** חידוש: המשמרת הקודמת (באישור הלקוח, רק על משמרת שלו) */
  renewedFromShiftId?: string;
  /** מנהל שפותח את הרכישה עבור הלקוח. אותה עסקה ואותן בדיקות; בלעדיו הלקוח עצמו */
  adminId?: string;
  now?: Date;
  /** הסכום הכולל שהלקוח ראה לפני שאישר. לא פותחים חיוב בסכום גבוה ממנו */
  expectedAmountAgorot?: number;
}): Promise<StartedShiftPurchase> {
  const { userId, roomKey, windowId, startDate, clientKey, provider, now = new Date(), expectedAmountAgorot } = params;
  assertOnlineShiftPaymentAllowed(provider);
  if (params.adminId !== undefined) await assertAdminActor(params.adminId);
  if (!CLIENT_KEY.test(clientKey)) throw new PaymentFlowError(msg("BAD_REQUEST"), "INVALID");

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, status: true, adultDeclaredAt: true } });
  if (!user) throw new PaymentFlowError(msg("USER_NOT_FOUND"), "NOT_FOUND");
  if (user.role !== "CLIENT" || user.status !== "APPROVED") throw new PaymentFlowError(msg(user.role !== "CLIENT" ? "CLIENT_ONLY" : "NOT_APPROVED"), "FORBIDDEN");
  if (!user.adultDeclaredAt) throw new PaymentFlowError(msg("ADULT_DECLARATION_REQUIRED"), "FORBIDDEN");
  await assertShiftEligible(userId);

  // רכישות פתוחות שהחזקתן פקעה משתחררות לפני שבודקים התנגשות (best-effort: אינן חוסמות גם בלי זה)
  await expireStaleShiftPurchases({ provider, now, userId }).catch(() => {});

  const idempotencyKey = `shiftbuy:${userId}:${clientKey}`;
  const weekday = shiftWeekdayForStart(startDate);
  let payment = await prisma.payment.findUnique({ where: { idempotencyKey }, include: { shiftPurchase: true } });
  let resumed = false;
  if (payment) {
    // אותו מפתח לרכישה אחרת (משתמש/סוג שונה) נדחה
    if (payment.userId !== userId || payment.purpose !== "SHIFT_PURCHASE" || !payment.shiftPurchase) throw new PaymentFlowError(msg("REQUEST_ALREADY_USED"), "CONFLICT");
  } else {
    const plan = await buildPlan({ userId, roomKey, weekday, windowId, startDate, now });
    if (plan.conflicts.length > 0) throw new ShiftError(msg("SESSION_CONFLICTS"), "CONFLICT", { conflicts: plan.conflicts });
    const room = await prisma.room.findUniqueOrThrow({ where: { key: roomKey } });
    const holdExpiresAt = new Date(now.getTime() + SHIFT_HOLD_MINUTES * 60_000);
    try {
      payment = await prisma.$transaction(async (tx) => {
        // סדר נעילות: אזור החדר, ואז שורת הלקוח (כמו ביצירת משמרת והחזקות): בקשות מקבילות של אותו לקוח או לאותו חדר מסודרות בטור
        await lockRoomZone(tx, roomKey);
        await lockUserRow(tx, userId);
        const replay = await tx.payment.findUnique({ where: { idempotencyKey }, include: { shiftPurchase: true } });
        if (replay) return replay;
        // רכישה פתוחה אחת ללקוח: אותה משמרת מוחזרת כמות שהיא (אותו קישור); משמרת אחרת - חסימה מפורשת
        const open = await tx.shift.findFirst({
          where: { userId, status: "PENDING", holdExpiresAt: { gt: now }, purchasePayment: { status: "PENDING" } },
          include: { purchasePayment: { include: { shiftPurchase: true } } },
        });
        if (open?.purchasePayment) {
          if (open.roomId === room.id && open.windowId === windowId && open.startDate === startDate) {
            resumed = true;
            return open.purchasePayment;
          }
          throw new PaymentFlowError(msg("SESSION_PURCHASE_OPEN"), "PURCHASE_OPEN");
        }
        const openShifts = await tx.shift.count({ where: { userId, status: { in: ["PENDING", "ACTIVE", "SUSPENDED"] } } });
        if (openShifts >= MAX_OPEN_SHIFTS_PER_USER) throw new ShiftError(msg("SESSION_LIMIT", { max: MAX_OPEN_SHIFTS_PER_USER }), "CONFLICT");
        // בדיקת זמינות תחת הנעילה: אותה בדיקה כמו יצירת משמרת על ידי מנהל (הזמנות מאושרות, החזקות פעילות ומשמרות אחרות)
        const conflicts = await findRoomConflicts(tx, roomKey, plan.occurrences, now);
        if (conflicts.length > 0) throw new ShiftError(msg("SESSION_ROOM_TAKEN"), "CONFLICT", { conflicts });

        assertNotAboveShown(plan.totalAgorot, expectedAmountAgorot);
        const created = await tx.payment.create({
          data: {
            userId,
            purpose: "SHIFT_PURCHASE",
            amountAgorot: plan.totalAgorot,
            status: "PENDING",
            environment: environmentOf(provider),
            provider: provider.name,
            idempotencyKey,
          },
        });
        await insertShiftRows(tx, { plan, userId, roomId: room.id, weekday, windowId, startDate, clientKey, createdById: params.adminId ?? userId, renewedFromShiftId: params.renewedFromShiftId ?? null, purchasePaymentId: created.id, holdExpiresAt });
        return tx.payment.findUniqueOrThrow({ where: { id: created.id }, include: { shiftPurchase: true } });
      });
      if (params.adminId && !resumed) {
        await writeAudit(prisma, { action: "shift_purchase.opened_by_admin", adminId: params.adminId, userId, entityType: "Payment", entityId: payment.id, outcome: "ok", after: { amountAgorot: payment.amountAgorot, roomKey, startDate, windowId } });
      }
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      // בקשה מקבילה עם אותו מפתח הקדימה אותנו
      payment = await prisma.payment.findUniqueOrThrow({ where: { idempotencyKey }, include: { shiftPurchase: true } });
    }
  }
  const shift = payment!.shiftPurchase;
  if (!shift) throw new PaymentFlowError(msg("PURCHASE_NOT_FOUND"), "NOT_FOUND");
  const done = (extra: Partial<StartedShiftPurchase> = {}): StartedShiftPurchase => ({
    shiftId: shift.id,
    paymentId: payment!.id,
    providerPaymentId: payment!.providerPaymentId ?? undefined,
    totalAgorot: payment!.amountAgorot,
    sessions: SESSIONS_TOTAL,
    maxPayments: maxPaymentsForAmount(payment!.amountAgorot),
    holdExpiresAt: (shift.holdExpiresAt ?? now).toISOString(),
    status: payment!.status,
    ...(resumed ? { resumed: true } : {}),
    ...extra,
  });
  if (payment!.status !== "PENDING" || shift.status !== "PENDING") return done({ status: shift.status === "ACTIVE" ? "SUCCEEDED" : payment!.status });
  // רכישה קיימת שממשיכים אותה
  assertNotAboveShown(payment!.amountAgorot, expectedAmountAgorot);

  // בקשה קודמת ל-Make נשלחה ולא התקבלה תשובה: ייתכן שנוצר קישור. לא יוצרים קישור נוסף ולא מנחשים - בירור מנהל
  const stateProvider = provider as CreateStateProvider;
  if (!payment!.providerPaymentId && stateProvider.getCreateRequestState && (await stateProvider.getCreateRequestState(payment!.idempotencyKey)) === "unknown") {
    await sendOpsAlertOnce({ kind: "LINK_UNKNOWN", paymentId: payment!.id, environment: provider.environment, amountAgorot: payment!.amountAgorot });
    throw new PaymentFlowError(msg("PAYMENT_STATE_UNKNOWN"), "LINK_UNKNOWN");
  }

  // אידמפוטנטי מול הספק לפי אותו מפתח: קריסה לפני שמירת המזהה לא תיצור תשלום שני, והמשך רכישה מחזיר את הקישור הקיים.
  // maxPayments: Make מעביר ל-Grow את מספר התשלומים המרבי (עסקה אחת, פריסה לפי maxPaymentsForAmount). הסכום תמיד המחיר הכולל
  const roomName = (await prisma.room.findUnique({ where: { id: shift.roomId }, select: { name: true } }))?.name ?? "";
  const request = await provider.createPaymentRequest({
    amountAgorot: payment!.amountAgorot,
    currency: "ILS",
    description: `משמרת: ${SESSIONS_TOTAL} מפגשים${roomName ? ` (${roomName})` : ""}`,
    idempotencyKey: payment!.idempotencyKey,
    customerRef: userId,
    metadata: { shiftId: shift.id, paymentId: payment!.id, maxPayments: String(maxPaymentsForAmount(payment!.amountAgorot)) },
  });
  if (!payment!.providerPaymentId) {
    await prisma.payment.updateMany({ where: { id: payment!.id, providerPaymentId: null }, data: { providerPaymentId: request.providerPaymentId } });
    await audit(payment!.id, "create", "ok");
  }
  return done({ providerPaymentId: request.providerPaymentId, checkoutUrl: request.checkoutUrl });
}

/** המפגש הראשון של תקופה מחודשת: השבוע שאחרי הסיום, ולא בעבר */
export function renewalStartDate(shift: { endDate: string; weekday: number }, now: Date = new Date()): string {
  const today = jerusalemTodayIso(now);
  let startDate = addDays(shift.endDate, 7);
  while (weekdayOf(startDate) !== shift.weekday) startDate = addDays(startDate, 1);
  while (startDate < today) startDate = addDays(startDate, 7);
  return startDate;
}

/** המשמרת לחידוש (לקוח: רק שלו) ותאריך המפגש הראשון של התקופה החדשה */
async function renewalOf(params: { userId?: string; adminId?: string; shiftId: string; now: Date }) {
  const { userId, adminId, shiftId, now } = params;
  if (adminId !== undefined) await assertAdminActor(adminId);
  else if (!userId) throw new ShiftError(msg("SESSION_NOT_FOUND"), "NOT_FOUND");
  const shift = await prisma.shift.findFirst({ where: { id: shiftId, ...(adminId === undefined ? { userId } : {}) }, include: { room: true } });
  if (!shift) throw new ShiftError(msg("SESSION_NOT_FOUND"), "NOT_FOUND");
  if (shift.status === "CANCELLED" || shift.status === "PENDING") throw new ShiftError(msg("SESSION_NOT_RENEWABLE"), "CONFLICT");
  return { shift, startDate: renewalStartDate(shift, now) };
}

/** המחיר הנוכחי של חידוש, להצגה ללקוח לפני שהוא מאשר */
export async function quoteShiftRenewal(params: { userId: string; shiftId: string; now?: Date }): Promise<ShiftQuote> {
  const { userId, shiftId, now = new Date() } = params;
  const { shift, startDate } = await renewalOf({ userId, shiftId, now });
  return quoteShiftPurchase({ userId, roomKey: shift.room.key, windowId: shift.windowId, startDate, now });
}

/**
 * חידוש משמרת: אותו חדר/יום/משמרת, מהשבוע שאחרי סיום התקופה (או מהיום הפנוי הקרוב), במחיר הנוכחי, באישור מפורש. אותה רכישה
 * בדיוק (עסקה אחת, החזקה, תשלום), ללא חידוש אוטומטי. לקוח מחדש רק משמרת שלו; מנהל (adminId) מחדש עבור בעל המשמרת.
 */
export async function startShiftRenewal(params: { userId?: string; adminId?: string; shiftId: string; confirm: unknown; clientKey: string; provider: PaymentProvider; now?: Date; expectedAmountAgorot?: number }) {
  const { userId, adminId, shiftId, clientKey, provider, now = new Date(), expectedAmountAgorot } = params;
  if (params.confirm !== true) throw new ShiftError(msg("RENEW_CONFIRM_REQUIRED"), "INVALID");
  const { shift, startDate } = await renewalOf({ userId, adminId, shiftId, now });
  return startShiftPurchase({ userId: shift.userId, roomKey: shift.room.key, windowId: shift.windowId, startDate, clientKey, provider, renewedFromShiftId: shift.id, adminId, now, expectedAmountAgorot });
}

// ───────────────────────────── שורות המשמרת (משותף לרכישה באשראי ולפתיחה ידנית) ─────────────────────────────

type SessionPlan = Awaited<ReturnType<typeof buildPlan>>;

/**
 * יוצר משמרת, שלוש שורות פריסה ו-12 מפגשים. holdExpiresAt קיים = ממתינה לתשלום (PENDING); null = פעילה מיד.
 * chargesPaid רלוונטי רק לפעילה: true כשהתשלום התקבל, false בתשלום דחוי.
 */
async function insertShiftRows(
  tx: Prisma.TransactionClient,
  p: { plan: SessionPlan; userId: string; roomId: string; weekday: number; windowId: string; startDate: string; clientKey: string; createdById: string; renewedFromShiftId: string | null; purchasePaymentId: string | null; holdExpiresAt: Date | null; chargesPaid?: boolean; now?: Date }
) {
  const { plan, userId, roomId, holdExpiresAt } = p;
  const shift = await tx.shift.create({
    data: {
      userId,
      roomId,
      weekday: p.weekday,
      windowId: p.windowId,
      startDate: p.startDate,
      endDate: plan.endDate,
      status: holdExpiresAt ? "PENDING" : "ACTIVE",
      occurrencePriceAgorot: Math.round(plan.monthlyPriceAgorot / 4),
      monthlyPriceAgorot: plan.monthlyPriceAgorot,
      sessionModel: SESSIONS_MODEL,
      sessionsTotal: SESSIONS_TOTAL,
      renewedFromShiftId: p.renewedFromShiftId,
      idempotencyKey: `shift:${userId}:${p.clientKey}`,
      createdById: p.createdById,
      purchasePaymentId: p.purchasePaymentId,
      holdExpiresAt,
    },
  });
  for (const m of plan.groups) {
    await tx.shiftCharge.create({
      data: { shiftId: shift.id, month: m.month, dueDate: m.dueDate, amountAgorot: m.amountAgorot, occurrenceCount: m.count, isFirst: m.isFirst, ...(p.chargesPaid ? { status: "PAID" as const, paidAt: p.now, note: `manual_single_payment:${p.purchasePaymentId}` } : { status: "PENDING" as const }) },
    });
  }
  for (const occ of plan.occurrences) {
    if (occ.skipReason) {
      await tx.shiftOccurrence.create({
        data: { shiftId: shift.id, date: occ.date, month: occ.month, startTime: occ.startTime, endTime: occ.endTime, priceAgorot: occ.priceAgorot, status: "SKIPPED_CLOSED_DAY", statusNote: occ.skipReason },
      });
      continue;
    }
    const appointment = await tx.appointment.create({
      data: { userId, roomId, startTime: occ.startTime, endTime: occ.endTime, status: holdExpiresAt ? "PENDING_PAYMENT" : "CONFIRMED", holdExpiresAt, source: "SHIFT", notes: holdExpiresAt ? "משמרת: ממתינה לתשלום" : "משמרת" },
    });
    await tx.shiftOccurrence.create({
      data: { shiftId: shift.id, date: occ.date, month: occ.month, startTime: occ.startTime, endTime: occ.endTime, priceAgorot: occ.priceAgorot, appointmentId: appointment.id, sessionNumber: occ.sessionNumber ?? null },
    });
  }
  return shift;
}

/**
 * מנהל פותח משמרת עבור לקוח בלי סליקה: מזומן/העברה שהתקבלו בפועל (Payment ידני אחד על כל המחיר) או תשלום דחוי (חוב).
 * המשמרת פעילה מיד. אותן בדיקות זכאות, זמינות, מגבלות ומחיר כמו ברכישה באשראי. אידמפוטנטי לפי clientKey.
 */
export async function createManualShiftOrder(params: {
  adminId: string;
  userId: string;
  roomKey: RoomKey;
  windowId: string;
  startDate: string;
  clientKey: string;
  method: unknown;
  expectedTotalAgorot: unknown;
  paidOn?: unknown;
  reference?: unknown;
  confirmReceived?: unknown;
  environment: "SANDBOX" | "LIVE";
  now?: Date;
}) {
  const { adminId, userId, roomKey, windowId, startDate, clientKey, now = new Date() } = params;
  await assertAdminActor(adminId);
  if (!CLIENT_KEY.test(clientKey)) throw new PaymentFlowError(msg("BAD_REQUEST"), "INVALID");
  const deferred = params.method === "DEFERRED";
  const receipt = deferred ? null : parseManualReceipt({ method: params.method, paidOn: params.paidOn, reference: params.reference, confirmReceived: params.confirmReceived }, now);
  const key = `shift:${userId}:${clientKey}`;
  const existing = await prisma.shift.findUnique({ where: { idempotencyKey: key } });
  if (existing) return { shiftId: existing.id, replayed: true };

  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, status: true, adultDeclaredAt: true } });
  if (!user) throw new PaymentFlowError(msg("USER_NOT_FOUND"), "NOT_FOUND");
  if (user.role !== "CLIENT" || user.status !== "APPROVED") throw new PaymentFlowError(msg(user.role !== "CLIENT" ? "CLIENT_ONLY" : "NOT_APPROVED"), "FORBIDDEN");
  if (!user.adultDeclaredAt) throw new PaymentFlowError(msg("ADULT_DECLARATION_REQUIRED"), "FORBIDDEN");
  await assertShiftEligible(userId);

  const weekday = shiftWeekdayForStart(startDate);
  const plan = await buildPlan({ userId, roomKey, weekday, windowId, startDate, now });
  if (plan.conflicts.length > 0) throw new ShiftError(msg("SESSION_CONFLICTS"), "CONFLICT", { conflicts: plan.conflicts });
  if (params.expectedTotalAgorot !== plan.totalAgorot) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
  const room = await prisma.room.findUniqueOrThrow({ where: { key: roomKey } });

  try {
    return await prisma.$transaction(async (tx) => {
      await lockRoomZone(tx, roomKey);
      await lockUserRow(tx, userId);
      const replay = await tx.shift.findUnique({ where: { idempotencyKey: key } });
      if (replay) return { shiftId: replay.id, replayed: true };
      if (await tx.shift.findFirst({ where: { userId, status: "PENDING", holdExpiresAt: { gt: now }, purchasePayment: { status: "PENDING" } } })) {
        throw new PaymentFlowError(msg("SESSION_PURCHASE_OPEN"), "PURCHASE_OPEN");
      }
      const openShifts = await tx.shift.count({ where: { userId, status: { in: ["PENDING", "ACTIVE", "SUSPENDED"] } } });
      if (openShifts >= MAX_OPEN_SHIFTS_PER_USER) throw new ShiftError(msg("SESSION_LIMIT", { max: MAX_OPEN_SHIFTS_PER_USER }), "CONFLICT");
      const conflicts = await findRoomConflicts(tx, roomKey, plan.occurrences, now);
      if (conflicts.length > 0) throw new ShiftError(msg("SESSION_ROOM_TAKEN"), "CONFLICT", { conflicts });

      const payment = deferred
        ? null
        : await tx.payment.create({
            data: { userId, purpose: "SHIFT_PURCHASE", amountAgorot: plan.totalAgorot, environment: params.environment, idempotencyKey: `shiftbuy:${userId}:${clientKey}`, ...manualPaymentFields(receipt!, adminId, now) },
          });
      const shift = await insertShiftRows(tx, { plan, userId, roomId: room.id, weekday, windowId, startDate, clientKey, createdById: adminId, renewedFromShiftId: null, purchasePaymentId: payment?.id ?? null, holdExpiresAt: null, chargesPaid: !deferred, now });
      if (deferred) {
        await tx.debt.create({ data: { userId, shiftId: shift.id, kind: "SHIFT_PURCHASE", amountAgorot: plan.totalAgorot, reason: "משמרת בתשלום דחוי", createdById: adminId } });
      }
      await rebalanceSessions12(tx, shift.id);
      await writeAudit(tx, { action: "shift_purchase.created_by_admin", adminId, userId, entityType: "Shift", entityId: shift.id, paymentId: payment?.id, outcome: "ok", after: { amountAgorot: plan.totalAgorot, method: deferred ? "DEFERRED" : receipt!.method, roomKey, startDate, windowId } });
      return { shiftId: shift.id, replayed: false };
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    const again = await prisma.shift.findUniqueOrThrow({ where: { idempotencyKey: key } });
    return { shiftId: again.id, replayed: true };
  }
}

// ───────────────────────────── אימות והפעלה ─────────────────────────────

export type ShiftFinalizeOutcome =
  | "SHIFT_ACTIVATED"
  | "ALREADY_ACTIVATED"
  | "PENDING"
  | "PAYMENT_FAILED"
  | "PAYMENT_CANCELLED"
  | "AMOUNT_MISMATCH"
  /** שולם אבל המשמרת לא הופעלה (שוחררה, בוטלה או שהמשמרות נתפסו): החריגה תועדה, והנהלה קיבלה התראה להחזר ידני */
  | "PAYMENT_REVIEW";

export interface ShiftFinalizeResult {
  outcome: ShiftFinalizeOutcome;
  paymentId: string;
  shiftId?: string;
}

type ActivateResult = "ACTIVATED" | "ALREADY" | "UNAVAILABLE" | "NOT_ACTIVATABLE";

/**
 * מפעיל משמרת אחרי שהעסקה אומתה, בטרנזקציה אחת תחת נעילת החדר: בדיקת זמינות מחדש (כולל החלשת החזקה שפקעה או שוחררה), אישור
 * המפגשים, סימון העסקה והחיובים כשולמים והפעלת המשמרת. משמרת ששוחררה בפקיעה (purchase_expired) משוחזרת רק אם כל המשמרות עדיין
 * פנויות ועדיין לא עברו; אחרת UNAVAILABLE (הלקוח שילם, החדרים כבר אינם פנויים: החזר ידני).
 */
async function activateInTx(paymentId: string, now: Date): Promise<ActivateResult> {
  const pre = await prisma.payment.findUnique({ where: { id: paymentId }, include: { shiftPurchase: { include: { room: true } } } });
  const shift = pre?.shiftPurchase;
  if (!pre || !shift) return "NOT_ACTIVATABLE";
  return prisma.$transaction(async (tx) => {
    await lockRoomZone(tx, shift.room.key);
    await lockPaymentRow(tx, paymentId);
    const cur = await tx.shift.findUniqueOrThrow({ where: { id: shift.id }, include: { occurrences: true } });
    if (cur.status === "ACTIVE") return "ALREADY" as const;
    const restorable = cur.status === "CANCELLED" && cur.cancelReason === RELEASE_EXPIRED;
    if (cur.status !== "PENDING" && !restorable) return "NOT_ACTIVATABLE" as const;

    const live = cur.occurrences.filter((o) => o.appointmentId && (o.status === "SCHEDULED" || (restorable && o.status === "CANCELLED" && o.statusNote === RELEASE_EXPIRED)));
    if (live.length === 0) return "NOT_ACTIVATABLE" as const;
    const own = live.map((o) => o.appointmentId!);
    const from = new Date(Math.min(...live.map((o) => o.startTime.getTime())));
    const to = new Date(Math.max(...live.map((o) => o.endTime.getTime())));
    const rows = await tx.appointment.findMany({
      where: { ...blockingAppointmentWhere(now), id: { notIn: own }, room: { key: { in: CONFLICTING_ROOM_KEYS[shift.room.key] } }, startTime: { lt: to }, endTime: { gt: from } },
      select: { startTime: true, endTime: true },
    });
    const taken = live.some((o) => o.startTime.getTime() <= now.getTime() || rows.some((r) => r.startTime < o.endTime && r.endTime > o.startTime));
    if (taken) return "UNAVAILABLE" as const;

    await tx.appointment.updateMany({ where: { id: { in: own } }, data: { status: "CONFIRMED", holdExpiresAt: null, notes: "משמרת" } });
    if (restorable) {
      await tx.shiftOccurrence.updateMany({ where: { shiftId: shift.id, status: "CANCELLED", statusNote: RELEASE_EXPIRED }, data: { status: "SCHEDULED", statusNote: null } });
    }
    await tx.payment.updateMany({ where: { id: paymentId, status: { not: "SUCCEEDED" } }, data: { status: "SUCCEEDED", paidAt: now, failureCode: null } });
    await tx.shift.update({ where: { id: shift.id }, data: { status: "ACTIVE", holdExpiresAt: null, cancelledAt: null, cancelReason: null } });
    // שלוש שורות הפריסה נסגרות יחד: העסקה אחת, ולכן אין להן Payment משלהן ואין חוב
    await tx.shiftCharge.updateMany({
      where: { shiftId: shift.id, status: { in: ["PENDING", "WAIVED", "FAILED"] } },
      data: { status: "PAID", paidAt: now, claimedAt: null, failureCode: null, graceUntil: null, note: `online_single_payment:${paymentId}` },
    });
    await rebalanceSessions12(tx, shift.id);
    await writeAudit(tx, { action: restorable ? "shift_purchase.restored_late_payment" : "shift_purchase.activated", userId: shift.userId, entityType: "Shift", entityId: shift.id, outcome: "ok", after: { paymentId, amountAgorot: pre.amountAgorot } });
    return "ACTIVATED" as const;
  });
}

/**
 * מאמת תשלום רכישת משמרת מול הספק ומפעיל את המשמרת. אידמפוטנטי ובטוח להרצה מקבילית (נעילת שורת התשלום ונעילת החדר: אותה עסקה
 * לא תפעיל פעמיים). גם webhook כפול או קישור ישן שחוזרים מקבלים ALREADY_ACTIVATED בלי שינוי. הסטטוס נשלף מהספק בצד השרת בלבד.
 */
export async function finalizeShiftPayment(params: { paymentId: string; provider: PaymentProvider; now?: Date; recheck?: boolean }): Promise<ShiftFinalizeResult> {
  const { paymentId, now = new Date(), recheck = false } = params;
  const payment = await prisma.payment.findUnique({ where: { id: paymentId }, include: { shiftPurchase: true } });
  if (!payment || payment.purpose !== "SHIFT_PURCHASE") throw new PaymentFlowError(msg("PAYMENT_NOT_FOUND"), "NOT_FOUND");
  // פעולה על עסקה קיימת נעשית מול הספק ששמור עליה (אפיון §3.5)
  const provider = await providerFor(prisma, payment.provider, params.provider);
  if (payment.provider !== provider.name || payment.environment !== environmentOf(provider)) throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
  const shift = payment.shiftPurchase;
  const result = (outcome: ShiftFinalizeOutcome): ShiftFinalizeResult => ({ outcome, paymentId: payment.id, shiftId: shift?.id });
  if (!shift || !Number.isInteger(payment.amountAgorot) || payment.amountAgorot <= 0) return result("AMOUNT_MISMATCH");

  const verify = async () => {
    const verified = await provider.getPaymentStatus(payment.providerPaymentId!);
    if (verified.providerPaymentId !== payment.providerPaymentId) throw new PaymentFlowError(msg("PAYMENT_VERIFY_FAILED"), "INVALID");
    return verified;
  };
  const paidOf = (v: VerifiedPaymentStatus): PaidTransaction[] => v.paidTransactions ?? [];
  const refundsOf = (v: VerifiedPaymentStatus): PaidTransaction[] => (v.refundTransactions?.length ? v.refundTransactions : [{ transactionId: "refund", amountAgorot: v.refundedAgorot }]);
  const flag = async (kind: "MULTIPLE_PAID" | "PAID_AFTER_CANCEL" | "REFUNDED", transactions: PaidTransaction[]) => {
    const { created } = await recordPaymentAnomaly({ paymentId: payment.id, kind, transactions, environment: provider.environment, now });
    if (created) await audit(payment.id, "status", "error", `anomaly_${kind.toLowerCase()}`);
  };
  const reviewPaid = async (transactions: PaidTransaction[]) => {
    await flag("PAID_AFTER_CANCEL", transactions.length > 0 ? transactions : [{ transactionId: "unknown", amountAgorot: payment.amountAgorot }]);
    await sendOpsAlertOnce({ kind: "SHIFT_REFUND_NEEDED", paymentId: payment.id, environment: provider.environment, amountAgorot: payment.amountAgorot, now });
    return result("PAYMENT_REVIEW");
  };

  if (payment.status === "SUCCEEDED") {
    // כבר הופעלה ולעולם לא תופעל שוב. בהתראת ספק בודקים רק אם נוסף חיוב או החזר על אותה רכישה, כדי לסמן אותו לטיפול
    if (recheck && payment.providerPaymentId) {
      const verified = await verify();
      if (verified.status === "SUCCEEDED" && paidOf(verified).length > 1) await flag("MULTIPLE_PAID", paidOf(verified));
      if ((verified.refundObserved || verified.refundedAgorot > 0) && (await prisma.refund.count({ where: { paymentId: payment.id } })) === 0) await flag("REFUNDED", refundsOf(verified));
    }
    return result("ALREADY_ACTIVATED");
  }
  if (!payment.providerPaymentId) return result("PENDING");

  // תשלום ששוחרר בפקיעה מתנהג כתשלום "שנכשל": אם התברר שבכל זאת שולם בסכום הנכון, ננסה להפעיל (אם המשמרות עדיין פנויות)
  const releasedByExpiry = payment.status === "CANCELLED" && payment.failureCode === PAYMENT_HOLD_EXPIRED;
  const verified = await verify();
  const decision = decidePackageVerification(releasedByExpiry ? "FAILED" : payment.status, payment.amountAgorot, verified);
  switch (decision.action) {
    case "REVIEW_REFUNDED":
      await flag("REFUNDED", refundsOf(verified));
      return result("PAYMENT_REVIEW");
    case "REVIEW_PAID_AFTER_CANCEL":
      return reviewPaid(paidOf(verified));
    case "MARK":
      await prisma.payment.updateMany({ where: { id: payment.id, status: "PENDING" }, data: { status: decision.status, failureCode: decision.failureCode ?? null } });
      await audit(payment.id, "status", "ok", decision.status.toLowerCase());
      return result(decision.status === "FAILED" ? "PAYMENT_FAILED" : "PAYMENT_CANCELLED");
    case "RETURN":
      if (decision.outcome === "AMOUNT_MISMATCH") await audit(payment.id, "status", "error", "amount_mismatch");
      return result(releasedByExpiry && decision.outcome === "PAYMENT_FAILED" ? "PAYMENT_CANCELLED" : decision.outcome);
    case "ACTIVATE": {
      const activated = await activateInTx(payment.id, now);
      if (activated === "ACTIVATED" || activated === "ALREADY") {
        if (activated === "ACTIVATED") await audit(payment.id, "status", "ok", releasedByExpiry ? "shift_restored_late_payment" : "shift_activated");
        if (decision.multiplePaid) await flag("MULTIPLE_PAID", paidOf(verified));
        return result(activated === "ACTIVATED" ? "SHIFT_ACTIVATED" : "ALREADY_ACTIVATED");
      }
      // שולם אבל אי אפשר להפעיל: אם המשמרת עוד ממתינה - משחררים אותה (המשמרות נפתחות), ומסמנים להחזר ידני
      if (activated === "UNAVAILABLE") await releaseShiftPurchase({ shiftId: shift.id, reason: RELEASE_UNAVAILABLE, paymentFailureCode: PAYMENT_UNAVAILABLE, now });
      return reviewPaid(paidOf(verified));
    }
  }
}

// ───────────────────────────── שחרור, ביטול ופקיעה ─────────────────────────────

/**
 * משחרר משמרת שממתינה לתשלום: המפגשים מבוטלים (המשמרות נפתחות), שורות הפריסה מסומנות WAIVED (אינן חוב), והתשלום הממתין
 * מסומן CANCELLED. אינו מוחק היסטוריה. רק משמרת במצב PENDING; פעולה חוזרת אינה עושה דבר. מחזיר true אם שוחררה עכשיו.
 */
export async function releaseShiftPurchase(params: { shiftId: string; reason: string; paymentFailureCode: string; now?: Date; db?: PrismaClient }): Promise<boolean> {
  const { shiftId, reason, paymentFailureCode, now = new Date(), db = prisma } = params;
  const head = await db.shift.findUnique({ where: { id: shiftId }, select: { room: { select: { key: true } }, purchasePaymentId: true } });
  if (!head?.purchasePaymentId) return false;
  const purchasePaymentId = head.purchasePaymentId;
  return db.$transaction(async (tx) => {
    // אותן נעילות וסדר כמו activateInTx (חדר, ואז תשלום): שחרור והפעלה מקבילים מתורגלים, ואחד מהם רואה את תוצאת השני
    await lockRoomZone(tx, head.room.key);
    await lockPaymentRow(tx, purchasePaymentId);
    const shift = await tx.shift.findUnique({ where: { id: shiftId }, include: { occurrences: true } });
    if (!shift || shift.status !== "PENDING" || !shift.purchasePaymentId) return false;
    const { count } = await tx.shift.updateMany({ where: { id: shiftId, status: "PENDING" }, data: { status: "CANCELLED", cancelledAt: now, cancelReason: reason, holdExpiresAt: null } });
    if (count !== 1) return false;
    const appointmentIds = shift.occurrences.filter((o) => o.status === "SCHEDULED").map((o) => o.appointmentId).filter((x): x is string => !!x);
    await tx.appointment.updateMany({ where: { id: { in: appointmentIds }, status: "PENDING_PAYMENT" }, data: { status: "CANCELLED", holdExpiresAt: null } });
    await tx.shiftOccurrence.updateMany({ where: { shiftId, status: "SCHEDULED" }, data: { status: "CANCELLED", statusNote: reason } });
    await tx.shiftCharge.updateMany({ where: { shiftId, status: "PENDING" }, data: { status: "WAIVED", note: `purchase_released:${reason}` } });
    await tx.payment.updateMany({ where: { id: shift.purchasePaymentId, status: { in: ["PENDING", "FAILED"] } }, data: { status: "CANCELLED", failureCode: paymentFailureCode } });
    await writeAudit(tx, { action: "shift_purchase.released", userId: shift.userId, entityType: "Shift", entityId: shiftId, outcome: "ok", reason });
    return true;
  });
}

/**
 * שחרור משמרות שהחזקתן פקעה (רצה מהתאוששות התשלומים התקופתית וכן בתחילת רכישה חדשה של אותו לקוח). לפני שחרור כל משמרת נבדק
 * מול הספק שלא שולמה בינתיים (שולמה: מופעלת); אם הספק אינו זמין - המשמרת נשארת כמות שהיא (גם כך אינה חוסמת אחרי הפקיעה).
 */
export async function expireStaleShiftPurchases(params: { provider: PaymentProvider; now?: Date; userId?: string; limit?: number }) {
  const { provider, now = new Date(), userId, limit = 50 } = params;
  const stale = await prisma.shift.findMany({
    where: { status: "PENDING", purchasePaymentId: { not: null }, holdExpiresAt: { lte: now }, ...(userId ? { userId } : {}) },
    select: { id: true, purchasePaymentId: true },
    orderBy: { holdExpiresAt: "asc" },
    take: limit,
  });
  let released = 0;
  let activated = 0;
  for (const s of stale) {
    try {
      const r = await finalizeShiftPayment({ paymentId: s.purchasePaymentId!, provider, now });
      if (r.outcome === "SHIFT_ACTIVATED") activated++;
      if (r.outcome === "PENDING" || r.outcome === "PAYMENT_FAILED") {
        if (await releaseShiftPurchase({ shiftId: s.id, reason: RELEASE_EXPIRED, paymentFailureCode: PAYMENT_HOLD_EXPIRED, now })) released++;
      }
    } catch {
      // הספק אינו זמין או תשובה לא תקינה: לא משחררים ולא מנחשים; ינוסה שוב בריצה הבאה
    }
  }
  return { checked: stale.length, released, activated };
}

/**
 * ביטול רכישה ממתינה ע"י הלקוח: מותר רק אחרי שהספק אישר שלא שולמה (תקלה זמנית באימות דוחה את הפעולה). תשלום מאוחר בקישור שבוטל
 * אינו מפעיל את המשמרת אוטומטית אלא מסומן להחזר ידני.
 */
export async function cancelShiftPurchase(params: { userId: string; shiftId: string; provider: PaymentProvider; now?: Date }): Promise<{ cancelled: boolean; outcome: ShiftFinalizeOutcome }> {
  const { userId, shiftId, provider, now = new Date() } = params;
  const shift = await prisma.shift.findFirst({ where: { id: shiftId, userId, purchasePaymentId: { not: null } } });
  if (!shift) throw new PaymentFlowError(msg("PURCHASE_NOT_FOUND"), "NOT_FOUND");
  if (shift.status !== "PENDING") return { cancelled: shift.status === "CANCELLED", outcome: shift.status === "ACTIVE" ? "ALREADY_ACTIVATED" : "PAYMENT_CANCELLED" };
  const r = await finalizeShiftPayment({ paymentId: shift.purchasePaymentId!, provider, now });
  if (r.outcome !== "PENDING" && r.outcome !== "PAYMENT_FAILED") return { cancelled: false, outcome: r.outcome };
  const released = await releaseShiftPurchase({ shiftId, reason: RELEASE_CUSTOMER, paymentFailureCode: PAYMENT_CUSTOMER_CANCEL, now });
  if (!released) {
    const again = await finalizeShiftPayment({ paymentId: shift.purchasePaymentId!, provider, now });
    return { cancelled: false, outcome: again.outcome };
  }
  return { cancelled: true, outcome: "PAYMENT_CANCELLED" };
}

/** הרכישה הפתוחה של הלקוח (אם יש), כולל קישור התשלום הקיים כשהספק יודע אותו בלי פנייה לרשת */
export async function getOpenShiftPurchase(userId: string, provider: PaymentProvider, now: Date = new Date()) {
  const shift = await prisma.shift.findFirst({
    where: { userId, status: "PENDING", holdExpiresAt: { gt: now }, purchasePayment: { status: "PENDING", provider: provider.name, environment: environmentOf(provider) } },
    include: { purchasePayment: true, room: { select: { key: true, name: true } } },
    orderBy: { createdAt: "desc" },
  });
  if (!shift?.purchasePayment) return null;
  const sp = provider as CreateStateProvider;
  const existing = sp.findExistingPaymentRequest ? await sp.findExistingPaymentRequest(shift.purchasePayment.idempotencyKey).catch(() => null) : null;
  return {
    shiftId: shift.id,
    paymentId: shift.purchasePayment.id,
    room: shift.room,
    weekday: shift.weekday,
    windowId: shift.windowId,
    startDate: shift.startDate,
    endDate: shift.endDate,
    totalAgorot: shift.purchasePayment.amountAgorot,
    sessions: SESSIONS_TOTAL,
    maxPayments: maxPaymentsForAmount(shift.purchasePayment.amountAgorot),
    holdExpiresAt: shift.holdExpiresAt!.toISOString(),
    checkoutUrl: existing?.checkoutUrl ?? null,
  };
}
