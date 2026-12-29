import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { isUniqueViolation } from "@/lib/payments/shared";
import { getEntryCode } from "@/lib/entry-code";
import { entryCodeEmail } from "@/lib/entry-code-email";
import { sendEmail } from "@/lib/email";

/**
 * מסירת קוד הכניסה באתר: רק ממסך האישור הראשוני של הזמנה שהושלמה, פעם אחת לכל הזמנה ולכל קהל.
 *  - OWNER: המזמין עצמו. מקבל את הקוד להצגה ואסימון לשליחה למייל.
 *  - ADMIN: מנהל שיצר את ההזמנה עבור לקוח. מקבל אסימון לשליחה למייל הלקוח בלבד, לא את הקוד.
 * הזמנת חדר שכבר הסתיימה (כולל הזמנה רטרואקטיבית) אינה מקבלת קוד: לא חשיפה, לא אסימון ולא שליחה.
 * ה"ראשוני" נאכף בשרת: שורה ייחודית להזמנה, ורק בתוך CONFIRM_WINDOW_MS מרגע האישור.
 */
export const CONFIRM_WINDOW_MS = 30 * 60_000;
export const MAX_SENDS = 3;
export const MAX_ATTEMPTS = 6;
export const RESEND_COOLDOWN_MS = 60_000;
/** שליחה שלא הסתיימה (השרת נפל באמצע) משתחררת אחרי הזמן הזה */
const SENDING_LOCK_MS = 60_000;

export type OrderRef = { kind: "BOOKING"; appointmentId: string } | { kind: "SHIFT"; shiftId?: string; paymentId?: string };
type Audience = "OWNER" | "ADMIN";

export function parseOrderRef(body: Record<string, unknown>): OrderRef | null {
  const id = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_-]{8,64}$/.test(v) ? v : undefined);
  if (body.kind === "BOOKING") {
    const appointmentId = id(body.appointmentId);
    return appointmentId ? { kind: "BOOKING", appointmentId } : null;
  }
  if (body.kind === "SHIFT") {
    const shiftId = id(body.shiftId);
    const paymentId = id(body.paymentId);
    return shiftId || paymentId ? { kind: "SHIFT", shiftId, paymentId } : null;
  }
  return null;
}

type Order = { id: string; userId: string; confirmedAt: Date };

/** הזמנה שהושלמה בחלון האישור, או null. מופע בודד של משמרת אינו "הזמנה": הקוד נמסר על המשמרת כולה */
async function completedOrder(ref: OrderRef, viewerId: string, audience: Audience, now: Date): Promise<Order | null> {
  const fresh = (at: Date | null): at is Date => !!at && now.getTime() - at.getTime() <= CONFIRM_WINDOW_MS;
  if (ref.kind === "BOOKING") {
    const a = await prisma.appointment.findUnique({
      where: { id: ref.appointmentId },
      select: { id: true, userId: true, status: true, source: true, confirmedAt: true, endTime: true },
    });
    if (!a || a.status !== "CONFIRMED" || a.source === "SHIFT" || a.endTime <= now || !fresh(a.confirmedAt)) return null;
    if (audience === "OWNER" ? a.userId !== viewerId : a.source !== "ADMIN") return null;
    return { id: a.id, userId: a.userId, confirmedAt: a.confirmedAt };
  }
  const s = await prisma.shift.findFirst({
    where: ref.shiftId ? { id: ref.shiftId } : { purchasePaymentId: ref.paymentId! },
    select: { id: true, userId: true, status: true, createdById: true, activatedAt: true },
  });
  if (!s || s.status !== "ACTIVE" || !fresh(s.activatedAt)) return null;
  if (audience === "OWNER" ? s.userId !== viewerId : s.createdById === s.userId) return null;
  return { id: s.id, userId: s.userId, confirmedAt: s.activatedAt };
}

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** תופס את ה"פעם האחת" של ההזמנה לקהל הזה. null = כבר נתפסה (רענון, כניסה חוזרת, לשונית נוספת) */
async function claimGrant(order: Order, kind: OrderRef["kind"], audience: Audience, viewerId: string, now: Date) {
  const token = randomBytes(32).toString("base64url");
  try {
    const grant = await prisma.entryCodeGrant.create({
      data: { orderKind: kind, orderId: order.id, audience, viewerId, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + CONFIRM_WINDOW_MS) },
    });
    return { grantId: grant.id, token };
  } catch (err) {
    if (isUniqueViolation(err)) return null;
    throw err;
  }
}

export type Reveal = { code: string; email: { grantId: string; token: string } | null };

/** למזמין: הקוד להצגה. null = אין מה להציג (לא זכאי, כבר נחשף, או שלא הוגדר קוד) */
export async function revealEntryCode(ref: OrderRef, viewerId: string, now = new Date()): Promise<Reveal | null> {
  const order = await completedOrder(ref, viewerId, "OWNER", now);
  if (!order) return null;
  const code = await getEntryCode();
  const grant = await claimGrant(order, ref.kind, "OWNER", viewerId, now);
  if (!grant || !code) return null;
  const user = await prisma.user.findUnique({ where: { id: order.userId }, select: { email: true } });
  return { code, email: user?.email ? grant : null };
}

/** למנהל: אסימון לשליחת הקוד ללקוח. null = אין כפתור (אין מייל ללקוח, לא הוגדר קוד, או שהמסך כבר אינו הראשוני) */
export async function prepareAdminDelivery(ref: OrderRef, adminId: string, now = new Date()) {
  const order = await completedOrder(ref, adminId, "ADMIN", now);
  if (!order) return null;
  const user = await prisma.user.findUnique({ where: { id: order.userId }, select: { email: true } });
  if (!user?.email || !(await getEntryCode())) return null;
  return claimGrant(order, ref.kind, "ADMIN", adminId, now);
}

export type SendResult = { ok: true } | { ok: false; reason: "INVALID" | "LIMIT" | "TOO_SOON" | "UNAVAILABLE" | "FAILED" };

/**
 * שולח את הקוד למייל של בעל ההזמנה. האסימון קושר את הבקשה למסך האישור הראשוני ולמשתמש שקיבל אותו; הנמען נקבע
 * בשרת בלבד. הצלחה מוחזרת רק אחרי שספק המייל קיבל את ההודעה.
 */
export async function sendEntryCodeEmail(params: { grantId: string; token: string; viewerId: string; isAdmin: boolean; now?: Date }, send: typeof sendEmail = sendEmail): Promise<SendResult> {
  const { grantId, token, viewerId, isAdmin, now = new Date() } = params;
  const grant = await prisma.entryCodeGrant.findUnique({ where: { id: grantId } });
  const given = Buffer.from(hashToken(token));
  if (!grant || grant.viewerId !== viewerId || !timingSafeEqual(given, Buffer.from(grant.tokenHash)) || grant.expiresAt <= now) return { ok: false, reason: "INVALID" };
  if (grant.audience === "ADMIN" && !isAdmin) return { ok: false, reason: "INVALID" };

  const order = await currentOrder(grant.orderKind, grant.orderId, now);
  if (!order || (grant.audience === "OWNER" && order.userId !== viewerId)) return { ok: false, reason: "INVALID" };
  if (grant.sendCount >= MAX_SENDS || grant.attemptCount >= MAX_ATTEMPTS) return { ok: false, reason: "LIMIT" };
  if (grant.lastSentAt && now.getTime() - grant.lastSentAt.getTime() < RESEND_COOLDOWN_MS) return { ok: false, reason: "TOO_SOON" };

  const code = await getEntryCode();
  const user = await prisma.user.findUnique({ where: { id: order.userId }, select: { name: true, email: true } });
  if (!code || !user?.email) return { ok: false, reason: "UNAVAILABLE" };

  // נעילה אטומית: לחיצה כפולה או בקשות מקבילות שולחות מייל אחד
  const claimed = await prisma.entryCodeGrant.updateMany({
    where: {
      id: grant.id,
      sendCount: grant.sendCount,
      attemptCount: grant.attemptCount,
      OR: [{ sendingAt: null }, { sendingAt: { lt: new Date(now.getTime() - SENDING_LOCK_MS) } }],
    },
    data: { sendingAt: now, attemptCount: { increment: 1 } },
  });
  if (claimed.count !== 1) return { ok: false, reason: "TOO_SOON" };

  try {
    await send(entryCodeEmail({ to: user.email, name: user.name, code }));
  } catch (err) {
    // קוד השגיאה של תשתית המייל קצר ואינו כולל כתובת או תוכן
    console.error("[entry-code] email send failed", err instanceof Error ? err.message.slice(0, 80) : "unknown");
    await prisma.entryCodeGrant.update({ where: { id: grant.id }, data: { sendingAt: null } });
    return { ok: false, reason: "FAILED" };
  }
  await prisma.entryCodeGrant.update({ where: { id: grant.id }, data: { sendingAt: null, lastSentAt: now, sendCount: { increment: 1 } } });
  return { ok: true };
}

/** ההזמנה עדיין תקפה בעת השליחה (לא בוטלה ולא הסתיימה בינתיים) */
async function currentOrder(kind: string, id: string, now: Date): Promise<{ userId: string } | null> {
  if (kind === "BOOKING") return prisma.appointment.findFirst({ where: { id, status: "CONFIRMED", endTime: { gt: now } }, select: { userId: true } });
  return prisma.shift.findFirst({ where: { id, status: "ACTIVE" }, select: { userId: true } });
}
