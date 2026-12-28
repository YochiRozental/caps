import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { expireStaleCalls, relinkUser } from "@/lib/calls/ingest";
import { listCalls, parseCallFilters } from "@/lib/calls/query";

const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  if (!(await requireAdmin())) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const filters = parseCallFilters(params);
  const page = Math.max(1, Math.min(10_000, Math.floor(Number(params.get("page"))) || 1));
  await expireStaleCalls(prisma);
  if (filters.userId) await relinkUser(prisma, filters.userId);
  return NextResponse.json(await listCalls(prisma, filters, page), { headers });
}
