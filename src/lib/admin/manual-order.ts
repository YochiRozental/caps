import { prisma } from "@/lib/prisma";
import type { RoomKey } from "@/generated/prisma/client";
import { msg } from "@/lib/booking-messages";
import { activateManualPurchase, activateDeferredPackage, grantGiftPackage } from "@/lib/finance/package-admin";
import { FinanceError } from "@/lib/finance/errors";
import { isFinanceAdminEnabled } from "@/lib/finance/flag";
import { isManualMethod } from "@/lib/finance/manual-payment";
import { AdminPricingError, computeAdminPrice, parseAdminPricing } from "@/lib/payments/admin-pricing";
import { customHoursError, customPriceError } from "@/lib/payments/custom-package";
import { isOnlinePackageAllowed, isOnlineShiftPurchaseAvailable } from "@/lib/payments/online-scope";
import { startPackagePurchase } from "@/lib/payments/packages";
import { findHoursPackage } from "@/lib/payments/pricing";
import { getRegularPricing, packageOptionsFor } from "@/lib/payments/pricing-db";
import type { PaymentProvider } from "@/lib/payments/provider";
import { PaymentFlowError, environmentOf } from "@/lib/payments/shared";
import { createManualShiftOrder, quoteShiftPurchase, startShiftPurchase } from "@/lib/shifts/purchase";

/**
 * "יצירה ידנית עבור לקוח" לכרטיסייה ולססיה: נקודת כניסה אחת לכל אמצעי התשלום. אינה מנגנון תשלום: כל אמצעי מועבר לשירות
 * הקיים שלו (Grow, הפעלה ידנית, תשלום דחוי). הזמנת חדר עוברת בנתיבי ההחזקה הקיימים (holds).
 */

const roleGuard = async (adminId: string) => {
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { role: true } });
  if (admin?.role !== "ADMIN") throw new PaymentFlowError(msg("ADMIN_ONLY"), "FORBIDDEN");
};

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** תשלום ידני ודחוי נרשמים בכרטיס הכספי, ולכן זמינים רק כשהניהול הכספי פעיל */
function assertFinance() {
  if (!isFinanceAdminEnabled()) throw new FinanceError("רישום תשלום ידני או דחוי אינו פעיל בסביבה זו", "INVALID");
}

async function packageOption(hours: unknown, workshop: boolean) {
  const pricing = await getRegularPricing();
  const option = typeof hours === "number" ? findHoursPackage(hours, packageOptionsFor(pricing, workshop)) : undefined;
  if (!option) throw new FinanceError("כרטיסייה לא קיימת במחירון", "INVALID");
  return option;
}

/** כרטיסייה מותאמת אישית: מחירה הוא מה שהמנהל קבע. הנתיבים למנהל בלבד, והערכים נבדקים כאן בשרת */
function customOption(body: Record<string, unknown>) {
  const error = customHoursError(body.hours) ?? customPriceError(body.priceAgorot);
  if (error) throw new FinanceError(error, "INVALID");
  return { hours: body.hours as number, priceAgorot: body.priceAgorot as number };
}

export async function quoteManualOrder(body: Record<string, unknown>, provider: PaymentProvider) {
  const userId = text(body.userId);
  if (body.kind === "PACKAGE") {
    const workshop = body.workshop === true;
    const custom = body.custom === true;
    const option = custom ? customOption(body) : await packageOption(body.hours, workshop);
    // מותאמת אישית באשראי: כרטיסייה רגילה בלבד (כמו במחירון, סדנאות אינן משולמות באשראי) ובמחיר חיובי
    const cardAvailable = custom ? option.priceAgorot > 0 && (!workshop || provider.name === "mock") : isOnlinePackageAllowed(provider, option.hours, workshop);
    return { listAgorot: option.priceAgorot, cardAvailable, manualAvailable: isFinanceAdminEnabled() };
  }
  if (body.kind === "SHIFT") {
    const quote = await quoteShiftPurchase({ userId, roomKey: text(body.roomKey) as RoomKey, windowId: text(body.windowId), startDate: text(body.startDate) });
    return { listAgorot: quote.totalAgorot, cardAvailable: isOnlineShiftPurchaseAvailable(provider), manualAvailable: isFinanceAdminEnabled(), sessions: quote.sessions, endDate: quote.endDate, conflicts: quote.conflicts };
  }
  throw new FinanceError("סוג יצירה לא תקין", "INVALID");
}

export async function createManualOrder(body: Record<string, unknown>, ctx: { adminId: string; provider: PaymentProvider }) {
  await roleGuard(ctx.adminId);
  const userId = text(body.userId);
  const clientKey = text(body.clientKey);
  const method = body.method;
  if (method !== "CARD" && method !== "DEFERRED" && method !== "GIFT" && !isManualMethod(method)) throw new FinanceError("יש לבחור אמצעי תשלום", "INVALID");
  if (method !== "CARD") assertFinance();
  if (method === "GIFT" && body.kind !== "PACKAGE") throw new FinanceError("יש לבחור אמצעי תשלום", "INVALID");
  const manual = { paidOn: body.paidOn, reference: body.reference, confirmReceived: body.confirmReceived };

  if (body.kind === "PACKAGE") {
    const workshop = body.workshop === true;
    const custom = body.custom === true;
    // מחיר 0 = מתנה, ורק כך: אין אמצעי תשלום, ואין הפעלת מתנה בכרטיסייה שיש לה מחיר
    const gift = custom && customOption(body).priceAgorot === 0;
    if (gift !== (method === "GIFT")) throw new FinanceError(gift ? "כרטיסיית מתנה מופעלת ללא תשלום" : "יש לבחור אמצעי תשלום", "INVALID");
    if (gift) {
      if (body.expectedAgorot !== 0) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
      const r = await grantGiftPackage({ userId, adminId: ctx.adminId, hours: body.hours, workshop, clientKey });
      return { status: "ACTIVE" as const, packageId: r.packageId, amountAgorot: 0 };
    }
    let pricing;
    try {
      pricing = parseAdminPricing(body.pricing);
    } catch (err) {
      if (err instanceof AdminPricingError) throw new FinanceError(err.message, "INVALID");
      throw err;
    }
    // למותאמת אישית אין מחיר מחירון שאפשר להנחות ממנו
    if (custom && pricing.mode !== "REGULAR") throw new FinanceError("בכרטיסייה מותאמת אישית קובעים מחיר כולל, בלי הנחה נוספת", "INVALID");
    if (method === "CARD") {
      const started = await startPackagePurchase({ userId, hours: body.hours as number, workshop, clientKey, provider: ctx.provider, admin: { adminId: ctx.adminId, pricing, expectedFinalAgorot: body.expectedAgorot, ...(custom ? { customPriceAgorot: body.priceAgorot as number } : {}) } });
      return { status: "AWAITING_PAYMENT" as const, paymentId: started.paymentId, checkoutUrl: started.checkoutUrl, amountAgorot: started.amountAgorot };
    }
    const option = custom ? customOption(body) : await packageOption(body.hours, workshop);
    const priced = pricing.mode === "REGULAR" ? null : computeAdminPrice(option.priceAgorot, pricing);
    const amountAgorot = priced ? priced.finalAgorot : option.priceAgorot;
    if (body.expectedAgorot !== amountAgorot) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
    if (method === "DEFERRED") {
      const r = await activateDeferredPackage({ userId, adminId: ctx.adminId, hours: body.hours, workshop, amountAgorot, clientKey, custom });
      return { status: "ACTIVE" as const, packageId: r.packageId, amountAgorot };
    }
    const r = await activateManualPurchase({ userId, adminId: ctx.adminId, hours: body.hours, workshop, amountAgorot, method, ...manual, clientKey, environment: environmentOf(ctx.provider), priced, custom });
    return { status: "ACTIVE" as const, packageId: r.packageId, amountAgorot };
  }

  if (body.kind === "SHIFT") {
    const roomKey = text(body.roomKey) as RoomKey;
    const windowId = text(body.windowId);
    const startDate = text(body.startDate);
    if (method === "CARD") {
      // המחיר שהמנהל ראה חייב להיות המחיר שייגבה
      const quote = await quoteShiftPurchase({ userId, roomKey, windowId, startDate });
      if (body.expectedAgorot !== quote.totalAgorot) throw new PaymentFlowError(msg("PRICE_CHANGED"), "PLAN_CHANGED");
      const started = await startShiftPurchase({ userId, roomKey, windowId, startDate, clientKey, provider: ctx.provider, adminId: ctx.adminId });
      return { status: "AWAITING_PAYMENT" as const, paymentId: started.paymentId, shiftId: started.shiftId, checkoutUrl: started.checkoutUrl, amountAgorot: started.totalAgorot, holdExpiresAt: started.holdExpiresAt };
    }
    const r = await createManualShiftOrder({ adminId: ctx.adminId, userId, roomKey, windowId, startDate, clientKey, method, expectedTotalAgorot: body.expectedAgorot, ...manual, environment: environmentOf(ctx.provider) });
    return { status: "ACTIVE" as const, shiftId: r.shiftId, amountAgorot: body.expectedAgorot as number };
  }
  throw new FinanceError("סוג יצירה לא תקין", "INVALID");
}
