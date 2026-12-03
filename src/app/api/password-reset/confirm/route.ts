import { NextResponse } from "next/server";
import { after } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { confirmPasswordReset, INVALID_TOKEN_MESSAGE } from "@/lib/password-reset";
import { sendPasswordChangedEmail } from "@/lib/notifications";

const schema = z.object({
  token: z.string().min(20).max(200),
  newPassword: z.string().min(1, "יש להזין סיסמה חדשה").max(200),
});

export async function POST(request: Request) {
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) {
    return NextResponse.json({ error: "בקשה לא תקינה" }, { status: 400 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    // טוקן בצורה לא תקינה = קישור לא תקף
    const tokenIssue = parsed.error.issues.some((i) => i.path[0] === "token");
    return NextResponse.json(
      { error: tokenIssue ? INVALID_TOKEN_MESSAGE : (parsed.error.issues[0]?.message ?? "נתונים לא תקינים") },
      { status: 400 },
    );
  }

  const result = await confirmPasswordReset(prisma, parsed.data.token, parsed.data.newPassword);
  if (!result.ok) {
    return NextResponse.json({ error: result.message, code: result.error }, { status: 400 });
  }

  after(async () => {
    try {
      await sendPasswordChangedEmail(result.email, result.name);
    } catch (error) {
      console.error("[password-reset] failed to send confirmation email:", error instanceof Error ? error.message : "unknown");
    }
  });
  return NextResponse.json({ ok: true });
}
