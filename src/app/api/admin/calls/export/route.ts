import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { callsCsv, parseCallFilters } from "@/lib/calls/query";

export async function GET(request: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const csv = await callsCsv(prisma, parseCallFilters(new URL(request.url).searchParams));
  return new NextResponse(csv, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="calls.csv"', "Cache-Control": "no-store" },
  });
}
