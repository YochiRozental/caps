import { NextResponse } from "next/server";
import { resumeShift } from "@/lib/shifts/lifecycle";
import { gateProvider, mutationGuard, notFound, requireAdminUser, shiftErrorResponse } from "@/lib/shifts/http";

/** החזרת משמרת מושעית לפעילות. מנהל בלבד */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!gateProvider()) return notFound();
  const blocked = mutationGuard(request);
  if (blocked) return blocked;
  const admin = await requireAdminUser();
  if (admin.response) return admin.response;
  const { id } = await params;
  try {
    return NextResponse.json(await resumeShift({ shiftId: id, adminId: admin.user.id }));
  } catch (err) {
    return shiftErrorResponse(err);
  }
}
