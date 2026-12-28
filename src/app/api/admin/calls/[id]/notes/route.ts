import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";

const noteSchema = z.object({ text: z.string().trim().min(1).max(2000) });

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  if (!session || !isSameOriginRequest(request) || !isJsonRequest(request)) return NextResponse.json({ error: "אין הרשאה" }, { status: 403 });
  const parsed = noteSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "יש לכתוב הערה (עד 2000 תווים)" }, { status: 400 });
  const { id } = await params;
  if (!(await prisma.callLog.findUnique({ where: { id }, select: { id: true } }))) return NextResponse.json({ error: "השיחה לא נמצאה" }, { status: 404 });
  await prisma.callNote.create({ data: { callId: id, authorId: session.user.id, authorName: session.user.name ?? "מנהל", text: parsed.data.text } });
  return NextResponse.json({ ok: true });
}
