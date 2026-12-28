import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";

export async function GET() {
  if (!(await requireAdmin())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  return NextResponse.json({ count: await prisma.callLog.count({ where: { handling: "PENDING" } }) }, { headers: { "Cache-Control": "no-store" } });
}
