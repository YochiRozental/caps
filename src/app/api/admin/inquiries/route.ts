import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminUser } from "@/lib/payments/flow";
import { recordingsAvailable } from "@/lib/yemot-recording";

/** פניות מהקו הטלפוני, למנהל בלבד. פתוחות תחילה */
export async function GET() {
  const admin = await requireAdminUser();
  if ("response" in admin) return admin.response;
  const inquiries = await prisma.lineInquiry.findMany({
    orderBy: [{ status: "desc" }, { createdAt: "desc" }],
    take: 200,
    include: { user: { select: { id: true, name: true, phone: true } } },
  });
  const incomplete = await prisma.user.findMany({
    where: { signupPending: true },
    orderBy: { createdAt: "desc" },
    take: 100,
    select: { id: true, name: true, phone: true, createdAt: true },
  });
  // החשבונות התואמים לפניות על הרשמה כפולה. חשבון שנמחק מאז נשאר בלי כרטיס
  const matchedIds = inquiries.flatMap((row) => [row.phoneMatchUserId, row.idMatchUserId]).filter((id): id is string => !!id);
  const matched = matchedIds.length
    ? await prisma.user.findMany({ where: { id: { in: matchedIds } }, select: { id: true, name: true, phone: true, signupPending: true } })
    : [];
  return NextResponse.json({ inquiries, incomplete, matched, recordingsAvailable: recordingsAvailable() });
}
