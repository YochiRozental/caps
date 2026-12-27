import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { cancelShiftPurchase, finalizeShiftPayment, getOpenShiftPurchase } from "@/lib/shifts/purchase";
import { adminPurchaseErrorResponse, adminPurchaseProvider } from "@/lib/shifts/admin-purchase-http";
import { mutationGuard, readJson, requireAdminUser, str } from "@/lib/shifts/http";

/**
 * משמרת שממתינה לתשלום, מצד המנהל: GET ?shiftId מחזיר את קישור התשלום הקיים; POST verify מאמת מול Grow ומפעיל אם שולם;
 * POST cancel מבטל (רק אחרי שהספק אישר שלא שולם). אין כאן סימון ידני כשולם.
 */
export async function GET(request: Request) {
  const gate = adminPurchaseProvider();
  if (gate.response) return gate.response;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const shiftId = new URL(request.url).searchParams.get("shiftId") ?? "";
  try {
    const shift = await prisma.shift.findUnique({ where: { id: shiftId }, select: { userId: true } });
    const open = shift ? await getOpenShiftPurchase(shift.userId, gate.provider) : null;
    return NextResponse.json({ open: open?.shiftId === shiftId ? { checkoutUrl: open.checkoutUrl, holdExpiresAt: open.holdExpiresAt, totalAgorot: open.totalAgorot } : null });
  } catch (err) {
    return adminPurchaseErrorResponse(err);
  }
}

export async function POST(request: Request) {
  const gate = adminPurchaseProvider();
  if (gate.response) return gate.response;
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const body = await readJson(request);
  const action = str(body?.action);
  const shiftId = str(body?.shiftId);
  const paymentId = str(body?.paymentId);
  try {
    const shift = shiftId
      ? await prisma.shift.findUnique({ where: { id: shiftId }, select: { id: true, userId: true, purchasePaymentId: true } })
      : await prisma.shift.findFirst({ where: { purchasePaymentId: paymentId ?? "" }, select: { id: true, userId: true, purchasePaymentId: true } });
    if (!shift?.purchasePaymentId) return NextResponse.json({ error: "לא נמצאה עסקה למשמרת זו" }, { status: 404 });
    if (action === "verify") return NextResponse.json(await finalizeShiftPayment({ paymentId: shift.purchasePaymentId, provider: gate.provider }));
    if (action === "cancel") return NextResponse.json(await cancelShiftPurchase({ userId: shift.userId, shiftId: shift.id, provider: gate.provider }));
    return NextResponse.json({ error: "פעולה לא תקינה" }, { status: 400 });
  } catch (err) {
    return adminPurchaseErrorResponse(err);
  }
}
