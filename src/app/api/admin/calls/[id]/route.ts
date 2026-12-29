import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { setHandling } from "@/lib/calls/query";

const denied = () => NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
const missing = () => NextResponse.json({ error: "השיחה לא נמצאה" }, { status: 404 });

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireAdmin())) return denied();
  const { id } = await params;
  const call = await prisma.callLog.findUnique({
    where: { id },
    include: {
      user: { select: { id: true, name: true } },
      events: { orderBy: [{ occurredAt: "asc" }, { createdAt: "asc" }], select: { id: true, source: true, type: true, occurredAt: true, data: true } },
      notes: { orderBy: { createdAt: "asc" }, select: { id: true, authorName: true, text: true, fromStatus: true, toStatus: true, createdAt: true } },
    },
  });
  // ימות מדווחת זמנים בשנייה שלמה: באותה שנייה הניתוק מוצג אחרון
  call?.events.sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || Number(a.type === "HANGUP") - Number(b.type === "HANGUP"));
  return call ? NextResponse.json(call, { headers: { "Cache-Control": "no-store" } }) : missing();
}

const patchSchema = z.object({ handling: z.enum(["NONE", "PENDING", "IN_PROGRESS", "DONE"]) });

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  if (!session || !isSameOriginRequest(request) || !isJsonRequest(request)) return denied();
  const parsed = patchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "סטטוס לא תקין" }, { status: 400 });
  const { id } = await params;
  const ok = await setHandling(prisma, id, parsed.data.handling, { id: session.user.id, name: session.user.name ?? "מנהל" });
  return ok ? NextResponse.json({ ok: true }) : missing();
}
