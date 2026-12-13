import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdminUser } from "@/lib/payments/flow";
import { messageBody } from "@/lib/booking-messages";

/**
 * האזנה להקלטה, דרך השרת: הטוקן של ימות המשיח אינו מגיע לדפדפן ואינו נרשם בלוג.
 * דורש YEMOT_API_TOKEN באתר; בלעדיו ההקלטה נשמעת בממשק של ימות.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminUser();
  if ("response" in admin) return admin.response;
  const { id } = await params;
  const inquiry = await prisma.lineInquiry.findUnique({ where: { id }, select: { recordingPath: true } });
  const token = process.env.YEMOT_API_TOKEN?.trim();
  if (!inquiry?.recordingPath || !token) return NextResponse.json(messageBody("NOT_FOUND"), { status: 404 });

  const res = await fetch("https://www.call2all.co.il/ym/api/DownloadFile", {
    method: "POST",
    body: new URLSearchParams({ token, path: `ivr2:${inquiry.recordingPath}` }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  if (!res?.ok || (res.headers.get("content-type") ?? "").includes("json")) return NextResponse.json(messageBody("NOT_FOUND"), { status: 404 });
  return new NextResponse(res.body, { headers: { "Content-Type": "audio/wav", "Cache-Control": "private, no-store" } });
}
