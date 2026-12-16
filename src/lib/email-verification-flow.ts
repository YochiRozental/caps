import type { PrismaClient } from "@/generated/prisma/client";
import { discardChallenge, issueCode, type CodePurpose } from "@/lib/email-verification";
import { sendVerificationCodeEmail } from "@/lib/notifications";

export type SendOutcome = { outcome: "sent" | "limited" | "skipped" } | { outcome: "send_failed"; reason: string } | { outcome: "cooldown"; retryAfterSeconds: number };

const errorCode = (err: unknown) => (err instanceof Error && /^[a-z0-9_]{1,60}$/.test(err.message) ? err.message : err instanceof Error ? err.name : "error");

/**
 * יוצר קוד ושולח אותו. כשל שליחה: האתגר נמחק (לא נשאר קוד שלא נשלח ולא נחסם ניסיון חוזר) ומוחזר "send_failed".
 * הלוג כולל קוד שגיאה קצר בלבד: לעולם לא כתובת, קוד או גוף.
 */
export async function sendVerificationCode(
  db: PrismaClient,
  params: { userId: string; email: string; ip?: string; purpose?: CodePurpose; channel?: "site" | "phone" | "google" },
): Promise<SendOutcome> {
  const issued = await issueCode(db, params);
  if (issued.status === "cooldown") return { outcome: "cooldown", retryAfterSeconds: issued.retryAfterSeconds };
  if (issued.status !== "sent") return { outcome: issued.status };
  try {
    const result = await sendVerificationCodeEmail(issued.to, issued.name, issued.code, issued.challengeId, params.channel);
    // מזהה ההודעה אצל הספק בלבד (לא כתובת/קוד): מאפשר לאתר את המייל בלוח הבקרה של הספק כשמשתמש מדווח שלא הגיע
    console.info(`[email-verification] sent messageId=${result?.messageId ?? "none"} toDomain=${issued.to.split("@")[1] ?? "?"}`);
    return { outcome: "sent" };
  } catch (err) {
    console.error(`[email-verification] send failed: ${errorCode(err)}`);
    await discardChallenge(db, issued.challengeId).catch(() => undefined);
    return { outcome: "send_failed", reason: errorCode(err) };
  }
}
