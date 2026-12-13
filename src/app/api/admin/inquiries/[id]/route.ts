import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminUser } from "@/lib/payments/flow";
import { writeAudit } from "@/lib/finance/audit";
import { messageBody } from "@/lib/booking-messages";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";

/** סימון פנייה כטופלה / פתוחה. אינו משנה הזמנה, תשלום או חשבון */
export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminUser();
  if ("response" in admin) return admin.response;
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) {
    return NextResponse.json(messageBody("BAD_REQUEST"), { status: 400 });
  }
  const { id } = await params;
  const status = (await request.json().catch(() => null))?.status;
  if (status !== "OPEN" && status !== "DONE") return NextResponse.json(messageBody("BAD_REQUEST"), { status: 400 });

  const current = await prisma.lineInquiry.findUnique({ where: { id }, select: { status: true, userId: true } });
  if (!current) return NextResponse.json(messageBody("NOT_FOUND"), { status: 404 });
  await prisma.$transaction(async (tx) => {
    await tx.lineInquiry.update({
      where: { id },
      data: { status, handledById: status === "DONE" ? admin.user.id : null, handledAt: status === "DONE" ? new Date() : null },
    });
    await writeAudit(tx, {
      action: "line_inquiry_status",
      adminId: admin.user.id,
      userId: current.userId ?? undefined,
      entityType: "LineInquiry",
      entityId: id,
      outcome: "ok",
      before: { status: current.status },
      after: { status },
    });
  });
  return NextResponse.json({ ok: true });
}
