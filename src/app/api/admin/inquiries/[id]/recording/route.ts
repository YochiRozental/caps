import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminUser } from "@/lib/payments/flow";
import { messageBody } from "@/lib/booking-messages";
import { MAX_RECORDING_BYTES, recordingDownloadPath, recordingsKey } from "@/lib/yemot-recording";

/**
 * האזנה להקלטה, דרך השרת: הטוקן של ימות המשיח אינו מגיע לדפדפן ואינו נרשם בלוג.
 * מנהלים בלבד. הנתיב נקרא מהמסד לפי מזהה הפנייה, לא מהבקשה, ומוגבל לקובצי הקלטה תחת /99/inquiries.
 * דורש YEMOT_DOWNLOAD_API_KEY באתר; בלעדיו ההקלטה נשמעת בממשק של ימות.
 */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminUser();
  if ("response" in admin) return admin.response;
  const { id } = await params;
  const inquiry = await prisma.lineInquiry.findUnique({ where: { id }, select: { recordingPath: true, secondRecordingPath: true, nameRecordingPath: true } });
  // part=2: ההקלטה השנייה של אותה פנייה. part=name: הקלטת השם. מהבקשה נבחר רק איזה שדה, לא נתיב
  const part = new URL(request.url).searchParams.get("part");
  const stored = part === "2" ? inquiry?.secondRecordingPath : part === "name" ? inquiry?.nameRecordingPath : inquiry?.recordingPath;
  const path = recordingDownloadPath(stored);
  const token = recordingsKey();
  if (!path || !token) return NextResponse.json(messageBody("NOT_FOUND"), { status: 404 });

  const res = await fetch("https://www.call2all.co.il/ym/api/DownloadFile", {
    method: "POST",
    body: new URLSearchParams({ token, path }),
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  const type = res?.headers.get("content-type") ?? "";
  const length = Number(res?.headers.get("content-length") ?? 0);
  if (!res?.ok || !res.body || type.includes("json") || type.includes("text") || length > MAX_RECORDING_BYTES) {
    return NextResponse.json(messageBody("NOT_FOUND"), { status: 404 });
  }
  return new NextResponse(res.body, {
    headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
