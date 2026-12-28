import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { yemotClientFromEnv } from "@/lib/calls/yemot/client";

/** רק קובצי שמע מתיקיית ההודעות. הנתיב מגיע מהמסד, לעולם לא מהדפדפן */
const ALLOWED = /^99\/inquiries\/[A-Za-z0-9_-]+\.wav$/;
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireAdmin())) return fail("אין הרשאה", 403);
  const { id } = await params;
  const call = await prisma.callLog.findUnique({ where: { id }, select: { recordingRef: true } });
  if (!call?.recordingRef || !ALLOWED.test(call.recordingRef)) return fail("אין הקלטה", 404);
  const client = yemotClientFromEnv();
  if (!client) return fail("החיבור לימות המשיח לא מוגדר", 503);
  try {
    return new NextResponse(await client.download(`/${call.recordingRef}`), { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store" } });
  } catch {
    return fail("טעינת ההקלטה נכשלה", 502);
  }
}
