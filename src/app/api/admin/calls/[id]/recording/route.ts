import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/require-admin";
import { prisma } from "@/lib/prisma";
import { yemotClientFromEnv } from "@/lib/calls/yemot/client";
import { cleanData } from "@/lib/calls/summary";

/** רק קובצי שמע מתיקיית ההודעות. הנתיב מגיע מהמסד, לעולם לא מהדפדפן */
const ALLOWED = /^99\/inquiries\/[A-Za-z0-9_-]+\.wav$/;
const fail = (error: string, status: number) => NextResponse.json({ error }, { status });

/** בלי פרמטרים: ההקלטה של השיחה. event=<מזהה> להודעה מסוימת, ועם part=name להקלטת השם שלה */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await requireAdmin())) return fail("אין הרשאה", 403);
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  const eventId = query.get("event");
  let ref: string | null | undefined;
  if (eventId) {
    const event = await prisma.callEvent.findFirst({ where: { id: eventId, callId: id, type: "VOICEMAIL" }, select: { data: true } });
    const data = cleanData((event?.data ?? undefined) as Record<string, unknown> | undefined);
    ref = query.get("part") === "name" ? data.nameRecordingRef : data.recordingRef;
  } else ref = (await prisma.callLog.findUnique({ where: { id }, select: { recordingRef: true } }))?.recordingRef;
  if (!ref || !ALLOWED.test(ref)) return fail("אין הקלטה", 404);
  const client = yemotClientFromEnv();
  if (!client) return fail("החיבור לימות המשיח לא מוגדר", 503);
  try {
    return new NextResponse(await client.download(`/${ref}`), { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store" } });
  } catch {
    return fail("טעינת ההקלטה נכשלה", 502);
  }
}
