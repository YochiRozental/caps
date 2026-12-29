import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { syncYemotCalls } from "@/lib/calls/yemot/sync";

export async function POST(request: Request) {
  if (!(await requireAdmin()) || !isSameOriginRequest(request) || !isJsonRequest(request)) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const run = syncYemotCalls(prisma);
  if (!run) return NextResponse.json({ error: "החיבור לימות המשיח לא מוגדר בסביבה הזו" }, { status: 503 });
  const state = await run;
  return state.ok ? NextResponse.json(state) : NextResponse.json({ error: "הסנכרון מול ימות המשיח נכשל", ...state }, { status: 502 });
}
