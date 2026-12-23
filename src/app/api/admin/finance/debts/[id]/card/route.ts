import { NextResponse } from "next/server";
import { adminRoute, readJson } from "@/lib/finance/http";
import { cancelDebtCardPayment, finalizeDebtPayment, startDebtCardPayment } from "@/lib/payments/debt-payment";
import { prisma } from "@/lib/prisma";

/** תשלום חוב באשראי (Grow): פתיחת קישור, בדיקת מצב וביטול קישור פתוח. החוב נסגר רק אחרי אימות בשרת */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return adminRoute(request, { write: true }, async ({ admin, provider }) => {
    const { id } = await params;
    const { action } = await readJson(request);
    if (action === "cancel") return NextResponse.json(await cancelDebtCardPayment({ debtId: id, provider }));
    if (action === "verify") {
      const open = await prisma.payment.findFirst({ where: { debtId: id, purpose: "DEBT", status: "PENDING" }, select: { id: true } });
      return NextResponse.json(open ? await finalizeDebtPayment({ paymentId: open.id, provider }) : { outcome: null });
    }
    return NextResponse.json(await startDebtCardPayment({ debtId: id, adminId: admin.id, provider }));
  });
}
