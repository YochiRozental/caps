import { prisma } from "@/lib/prisma";
import type { Prisma } from "@/generated/prisma/client";
import { debtRemaining } from "@/lib/payments/debts";
import { writeAudit } from "@/lib/finance/audit";
import { FinanceError, requireAgorot, requireClientKey, requireReason } from "@/lib/finance/errors";
import { manualPaymentFields, parseManualReceipt } from "@/lib/finance/manual-payment";

/**
 * ניהול חובות (שלב H) מעל מודל Debt הקיים. חוב לעולם לא נמחק ולעולם לא נסגר ללא תיעוד:
 *  - הסדרה בתשלום: רק תשלום חיצוני שהמנהל אישר במפורש, עם אסמכתה (או תשלום שאומת מול הספק), וסכום עד היתרה.
 *  - ויתור: סיבה חובה; ניתן חלקי.
 *  - כל שינוי נעשה תחת נעילת שורת החוב, עם מפתח אידמפוטנטיות, ונרשם ליומן הביקורת באותה טרנזקציה.
 * חוב פתוח אינו חוסם הזמנות; רק חסימה מפורשת של לקוח (blocks.ts) חוסמת.
 */

type Tx = Prisma.TransactionClient;

export async function lockDebt(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM "Debt" WHERE id = ${id} FOR UPDATE`;
  const debt = await tx.debt.findUnique({ where: { id } });
  if (!debt) throw new FinanceError("החוב לא נמצא", "NOT_FOUND");
  return debt;
}

const snapshot = (d: { status: string; amountAgorot: number; paidAgorot: number; waivedAgorot: number }) => ({
  status: d.status,
  amountAgorot: d.amountAgorot,
  paidAgorot: d.paidAgorot,
  waivedAgorot: d.waivedAgorot,
  remainingAgorot: debtRemaining(d),
});

/** מצב סגירה לפי הסכומים: שולם (אין ויתור) או נסגר בוויתור (כולל תשלום חלקי + ויתור על היתרה) */
function closedStatus(d: { paidAgorot: number; waivedAgorot: number }) {
  return d.waivedAgorot > 0 ? ("WAIVED" as const) : ("PAID" as const);
}

export interface SettleExternalInput {
  debtId: string;
  adminId: string;
  amountAgorot: unknown;
  /** אמצעי התשלום בפועל: CASH או BANK_TRANSFER */
  method: unknown;
  /** בהעברה בנקאית חובה; במזומן רשות (מספר קבלה) */
  reference?: unknown;
  paidOn?: unknown;
  confirmedExternalPayment: unknown;
  note?: unknown;
  clientKey: unknown;
  environment?: "SANDBOX" | "LIVE";
}

/**
 * רישום תשלום שהתקבל בפועל על חוב (תשלום דחוי). נוצר Payment רגיל (purpose = DEBT, ספק manual) וממנו שורת הסדרה: כך
 * התשלום נספר בדוחות פעם אחת, מופיע בהיסטוריה עם האמצעי בפועל, וניתן להחזר בתור הידני. אינו יוצר הזמנה או רכישה נוספת.
 */
export async function settleDebtExternal(input: SettleExternalInput) {
  const now = new Date();
  const amount = requireAgorot(input.amountAgorot);
  const key = requireClientKey(input.clientKey);
  const receipt = parseManualReceipt({ method: input.method, paidOn: input.paidOn, reference: input.reference, confirmReceived: input.confirmedExternalPayment }, now);
  const note = typeof input.note === "string" ? input.note.trim().slice(0, 500) : null;
  const idempotencyKey = `debt-settle:${input.debtId}:${key}`;

  return prisma.$transaction(async (tx) => {
    const debt = await lockDebt(tx, input.debtId);
    const replay = await tx.debtSettlement.findUnique({ where: { idempotencyKey } });
    if (replay) return { debt, settlement: replay, replayed: true };
    assertPayable(debt, amount);
    // קישור אשראי פתוח על אותו חוב: תשלום נוסף עלול לגבות פעמיים. מבטלים אותו קודם (או ממתינים לאימות שלו)
    if ((await tx.payment.count({ where: { debtId: debt.id, purpose: "DEBT", status: "PENDING" } })) > 0) {
      throw new FinanceError("קיים קישור תשלום באשראי פתוח לחוב זה. יש לבטל אותו לפני רישום תשלום אחר", "CONFLICT");
    }
    const payment = await tx.payment.create({
      data: {
        userId: debt.userId,
        purpose: "DEBT",
        debtId: debt.id,
        appointmentId: debtAppointmentId(debt),
        amountAgorot: amount,
        environment: input.environment ?? "LIVE",
        idempotencyKey,
        ...manualPaymentFields(receipt, input.adminId, now),
      },
    });
    const applied = await applyDebtPayment(tx, debt, { amountAgorot: amount, method: receipt.method, paymentId: payment.id, reference: receipt.reference, note, adminId: input.adminId, idempotencyKey, now });
    return { ...applied, replayed: false };
  });
}

/** רק חוב פתוח, ורק עד היתרה */
export function assertPayable(debt: { status: string; amountAgorot: number; paidAgorot: number; waivedAgorot: number }, amount: number) {
  if (debt.status !== "OPEN") throw new FinanceError(debt.status === "IN_REVIEW" ? "החוב בבירור; יש להכריע בבירור לפני הסדרה" : "החוב כבר סגור", "CONFLICT");
  const remaining = debtRemaining(debt);
  if (amount > remaining) throw new FinanceError("הסכום גדול מיתרת החוב", "INVALID", { remainingAgorot: remaining });
}

/** תשלום על חוב הזמנה נרשם גם על ההזמנה (לביטול/החזר). חובות מדיניות (ביטול מאוחר וכד') אינם מוחזרים בביטול */
export const debtAppointmentId = (debt: { kind: string; appointmentId: string | null }) => (debt.kind === "BOOKING" ? debt.appointmentId : null);

/** מחיל תשלום על חוב נעול: שורת הסדרה אחת לכל תשלום, ועדכון החוב. משותף לתשלום ידני ולתשלום באשראי שאומת */
export async function applyDebtPayment(
  tx: Tx,
  debt: Prisma.DebtGetPayload<object>,
  p: { amountAgorot: number; method: string; paymentId: string; reference: string | null; note: string | null; adminId: string; idempotencyKey: string; now: Date }
) {
  const settlement = await tx.debtSettlement.create({
    data: { debtId: debt.id, kind: "PAYMENT", amountAgorot: p.amountAgorot, method: p.method, paymentId: p.paymentId, reference: p.reference, reason: p.note, createdById: p.adminId, idempotencyKey: p.idempotencyKey },
  });
  const paidAgorot = debt.paidAgorot + p.amountAgorot;
  const closes = paidAgorot + debt.waivedAgorot === debt.amountAgorot;
  const updated = await tx.debt.update({
    where: { id: debt.id },
    data: { paidAgorot, ...(closes ? { status: closedStatus({ paidAgorot, waivedAgorot: debt.waivedAgorot }), resolvedAt: p.now, resolvedById: p.adminId } : {}) },
  });
  // משמרת בתשלום דחוי שהחוב שלה נסגר: שורות הפריסה מסומנות כשולמות
  if (closes && debt.shiftId) {
    await tx.shiftCharge.updateMany({ where: { shiftId: debt.shiftId, status: "PENDING" }, data: { status: "PAID", paidAt: p.now, note: `debt_paid:${debt.id}` } });
  }
  await writeAudit(tx, {
    action: "DEBT_SETTLED",
    adminId: p.adminId,
    userId: debt.userId,
    entityType: "Debt",
    entityId: debt.id,
    paymentId: p.paymentId,
    outcome: "ok",
    reason: p.note ?? `${p.method}:${(p.reference ?? "").slice(0, 60)}`,
    before: snapshot(debt),
    after: { ...snapshot(updated), settledAgorot: p.amountAgorot, method: p.method },
  });
  return { debt: updated, settlement };
}

export async function waiveDebt(input: { debtId: string; adminId: string; amountAgorot?: unknown; reason: unknown; clientKey: unknown }) {
  const reason = requireReason(input.reason);
  const key = requireClientKey(input.clientKey);
  const idempotencyKey = `debt-waive:${input.debtId}:${key}`;

  return prisma.$transaction(async (tx) => {
    const debt = await lockDebt(tx, input.debtId);
    const replay = await tx.debtSettlement.findUnique({ where: { idempotencyKey } });
    if (replay) return { debt, settlement: replay, replayed: true };
    if (debt.status !== "OPEN" && debt.status !== "IN_REVIEW") throw new FinanceError("החוב כבר סגור", "CONFLICT");
    const remaining = debtRemaining(debt);
    const amount = input.amountAgorot === undefined ? remaining : requireAgorot(input.amountAgorot);
    if (amount > remaining) throw new FinanceError("הסכום גדול מיתרת החוב", "INVALID", { remainingAgorot: remaining });

    const settlement = await tx.debtSettlement.create({
      data: { debtId: debt.id, kind: "WAIVER", amountAgorot: amount, reason, createdById: input.adminId, idempotencyKey },
    });
    const waivedAgorot = debt.waivedAgorot + amount;
    const closes = debt.paidAgorot + waivedAgorot === debt.amountAgorot;
    const updated = await tx.debt.update({
      where: { id: debt.id },
      data: { waivedAgorot, ...(closes ? { status: "WAIVED", resolvedAt: new Date(), resolvedById: input.adminId } : {}) },
    });
    await writeAudit(tx, {
      action: "DEBT_WAIVED",
      adminId: input.adminId,
      userId: debt.userId,
      entityType: "Debt",
      entityId: debt.id,
      outcome: "ok",
      reason,
      before: snapshot(debt),
      after: { ...snapshot(updated), waivedNowAgorot: amount },
    });
    return { debt: updated, settlement, replayed: false };
  });
}

/** סימון חוב כממתין לבירור (ובחזרה לפתוח). חוב בבירור לא ניתן להסדרה בתשלום עד הכרעה */
export async function setDebtReview(input: { debtId: string; adminId: string; inReview: boolean; note: unknown }) {
  const note = requireReason(input.note);
  return prisma.$transaction(async (tx) => {
    const debt = await lockDebt(tx, input.debtId);
    const from = input.inReview ? "OPEN" : "IN_REVIEW";
    if (debt.status !== from) throw new FinanceError(input.inReview ? "ניתן להעביר לבירור רק חוב פתוח" : "החוב אינו בבירור", "CONFLICT");
    const updated = await tx.debt.update({ where: { id: debt.id }, data: input.inReview ? { status: "IN_REVIEW", reviewNote: note } : { status: "OPEN", reviewNote: null } });
    await writeAudit(tx, {
      action: input.inReview ? "DEBT_REVIEW_OPENED" : "DEBT_REVIEW_CLOSED",
      adminId: input.adminId,
      userId: debt.userId,
      entityType: "Debt",
      entityId: debt.id,
      outcome: "ok",
      reason: note,
      before: snapshot(debt),
      after: snapshot(updated),
    });
    return updated;
  });
}

// ───────────────────────────── תצוגה ─────────────────────────────

export interface DebtFilters {
  userId?: string;
  q?: string;
  status?: string;
  from?: Date;
  to?: Date;
  minAgorot?: number;
  maxAgorot?: number;
}

const include = {
  user: { select: { id: true, name: true, email: true, phone: true, status: true } },
  appointment: { include: { room: { select: { name: true } } } },
  settlements: { orderBy: { createdAt: "asc" as const } },
  package: { select: { id: true, hours: true, workshop: true } },
  shift: { select: { id: true, startDate: true, endDate: true, room: { select: { name: true } } } },
  payments: { where: { status: "PENDING" as const }, select: { id: true } },
} satisfies Prisma.DebtInclude;

/** הקשרים לכרטיסייה/משמרת/קישור פתוח אינם חובה: מסכים שאינם צריכים אותם לא טוענים אותם */
type FullDebtRow = Prisma.DebtGetPayload<{ include: typeof include }>;
type DebtRow = Omit<FullDebtRow, "package" | "shift" | "payments"> & Partial<Pick<FullDebtRow, "package" | "shift" | "payments">>;

export function toDebtView(d: DebtRow) {
  const remaining = debtRemaining(d);
  const classification =
    d.status === "PAID" ? "PAID_ACTUAL" : d.status === "WAIVED" ? "WAIVED" : d.status === "IN_REVIEW" ? "IN_REVIEW" : "OPEN";
  return {
    id: d.id,
    user: d.user,
    status: d.status,
    classification,
    amountAgorot: d.amountAgorot,
    paidAgorot: d.paidAgorot,
    waivedAgorot: d.waivedAgorot,
    remainingAgorot: remaining,
    reason: d.reason,
    reviewNote: d.reviewNote,
    createdAt: d.createdAt.toISOString(),
    resolvedAt: d.resolvedAt?.toISOString() ?? null,
    source: d.appointment
      ? {
          kind: "BOOKING" as const,
          appointmentId: d.appointment.id,
          roomName: d.appointment.room.name,
          startTime: d.appointment.startTime.toISOString(),
          endTime: d.appointment.endTime.toISOString(),
          appointmentStatus: d.appointment.status,
        }
      : d.package
        ? { kind: "PACKAGE" as const, packageId: d.package.id, hours: d.package.hours, workshop: d.package.workshop }
        : d.shift
          ? { kind: "SHIFT" as const, shiftId: d.shift.id, roomName: d.shift.room.name, startDate: d.shift.startDate, endDate: d.shift.endDate }
          : { kind: "MANUAL" as const },
    pendingCardPaymentId: d.payments?.[0]?.id ?? null,
    settlements: d.settlements.map((s) => ({
      id: s.id,
      kind: s.kind,
      amountAgorot: s.amountAgorot,
      method: s.method,
      reference: s.reference,
      reason: s.reason,
      paymentId: s.paymentId,
      createdAt: s.createdAt.toISOString(),
    })),
  };
}

export async function listDebts(f: DebtFilters = {}) {
  const q = f.q?.trim();
  const where: Prisma.DebtWhereInput = {
    ...(f.userId ? { userId: f.userId } : {}),
    ...(f.status ? { status: f.status as never } : {}),
    ...(f.from || f.to ? { createdAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lt: f.to } : {}) } } : {}),
    ...(f.minAgorot !== undefined || f.maxAgorot !== undefined ? { amountAgorot: { ...(f.minAgorot !== undefined ? { gte: f.minAgorot } : {}), ...(f.maxAgorot !== undefined ? { lte: f.maxAgorot } : {}) } } : {}),
    ...(q ? { user: { OR: [{ name: { contains: q, mode: "insensitive" } }, { email: { contains: q, mode: "insensitive" } }, { phone: { contains: q } }] } } : {}),
  };
  const rows = await prisma.debt.findMany({ where, include, orderBy: { createdAt: "desc" }, take: 200 });
  return rows.map(toDebtView);
}

export async function getDebt(id: string) {
  const row = await prisma.debt.findUnique({ where: { id }, include });
  return row ? toDebtView(row) : null;
}
