import { NextResponse } from "next/server";
import { financeErrorResponse, mutationGuard, notFound, readJson, requireAdminUser } from "@/lib/finance/http";
import { getRuntimeProvider } from "@/lib/payments/runtime";
import type { PaymentProvider } from "@/lib/payments/provider";
import { adminPurchaseErrorResponse } from "@/lib/shifts/admin-purchase-http";
import { PaymentFlowError } from "@/lib/payments/shared";

/** נתיבי "יצירה ידנית עבור לקוח": ספק תשלום פעיל, הגנת CSRF, ומנהל שנבדק מול המסד */
export async function orderRoute(request: Request, handler: (ctx: { adminId: string; provider: PaymentProvider; body: Record<string, unknown> }) => Promise<unknown>) {
  const provider = getRuntimeProvider();
  if (!provider) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  try {
    return NextResponse.json(await handler({ adminId: admin.user.id, provider, body }));
  } catch (err) {
    // הודעות הרכישה מנוסחות ללקוח; למנהל מנסחים מחדש את השתיים שמבלבלות
    if (err instanceof PaymentFlowError && (err.code === "PURCHASE_OPEN" || err.reason === "ADULT_DECLARATION_REQUIRED")) return adminPurchaseErrorResponse(err);
    return financeErrorResponse(err);
  }
}
