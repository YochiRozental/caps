import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminUser } from "@/lib/payments/flow";

/** פניות מהקו הטלפוני, למנהל בלבד. פתוחות תחילה */
export async function GET() {
  const admin = await requireAdminUser();
  if ("response" in admin) return admin.response;
  const inquiries = await prisma.lineInquiry.findMany({
    orderBy: [{ status: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: { user: { select: { id: true, name: true, phone: true } } },
  });
  return NextResponse.json(inquiries);
}
