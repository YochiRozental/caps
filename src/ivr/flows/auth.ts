import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { globalRetryAfter, recordGlobalFailure, recordSuccess, reserveAttempt } from "@/lib/ivr-pin/throttle";
import { IVR_PIN_POLICY } from "@/lib/ivr-pin/policy";
import { Nav } from "@/ivr/engine";
import { linePayments, type Line, type Session } from "@/ivr/session";
import { publicExtension } from "@/ivr/flows/public";
import { offerPendingPhoneReset, replaceTemporaryPassword, resetPassword } from "@/ivr/flows/password";

const SCOPE = "IVR_LOGIN";
const MAX_HELP_ENTRIES = 3;
const ENTER_PASSWORD = "להתחברות הקישו סיסמה וסולמית, לעזרה הקישו כוכבית";
const WRONG_PASSWORD = "הסיסמה שגויה, נסו שוב, לעזרה הקישו כוכבית";
const PASSWORD_RESET = "הסיסמה הוחלפה, להתחברות הקישו אותה וסולמית";

/**
 * תפריט העזרה. כוכבית חוזרת להקשת הסיסמה; המעבר כאן אינו מאפס את מונה הניסיונות (הוא במסד).
 * מחזיר true רק אם הסיסמה הוחלפה כאן, כדי שההנחיה הבאה תהיה "הסיסמה הוחלפה, להתחברות הקישו אותה"
 */
async function help(line: Line, userId: string): Promise<boolean> {
  const { d } = line;
  for (;;) {
    try {
      const key = await d.menu("לאיפוס סיסמה הקישו 4, להסבר הקישו 7, למחירונים הקישו 8, לשירות לקוחות הקישו 9, לחזרה הקישו כוכבית", ["4", "7", "8", "9"]);
      if (key === "4") return await resetPassword(line, userId);
      await publicExtension(line, key);
    } catch (err) {
      if (err instanceof Nav) return false;
      throw err;
    }
  }
}

/** כניסה בסיסמת האתר. מחזיר null אם אין להמשיך */
export async function login(line: Line, userId: string): Promise<Session | null> {
  const { d } = line;
  let silentHelp = 0;
  let silences = 0;
  let prompt = ENTER_PASSWORD;
  // חיוג חוזר אחרי צינתוק: מציעים להקיש את הקוד לפני הקשת הסיסמה
  if (await offerPendingPhoneReset(line, userId)) prompt = PASSWORD_RESET;
  for (;;) {
    const answer = await d.secretOrSignal(prompt);
    prompt = ENTER_PASSWORD;
    if (answer === "silence") {
      // שתיקה: ההנחיה חוזרת פעם אחת, ורק שתיקה שנייה ברצף עוברת לעזרה
      if (++silences < 2) continue;
      silences = 0;
      if (++silentHelp >= MAX_HELP_ENTRIES) d.end("לא התקבלה סיסמה, להתראות");
      if (await help(line, userId)) prompt = PASSWORD_RESET;
      continue;
    }
    silences = 0;
    if (answer === "help") {
      if (await help(line, userId)) prompt = PASSWORD_RESET;
      continue;
    }
    const password = answer.value;

    const retry = await globalRetryAfter(prisma);
    const reservation = retry ? null : await reserveAttempt(prisma, { scope: SCOPE, subject: userId, policy: IVR_PIN_POLICY.verify });
    if (!reservation?.allowed) {
      const seconds = reservation ? reservation.retryAfterSeconds : retry!;
      d.say(`בוצעו יותר מדי ניסיונות, אפשר לנסות שוב בעוד ${Math.ceil(seconds / 60)} דקות`);
      if (await help(line, userId)) prompt = PASSWORD_RESET;
      continue;
    }

    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      await recordGlobalFailure(prisma, IVR_PIN_POLICY.global);
      if (reservation.attemptsLeft) {
        // חזרה ישירה להקשת הסיסמה. המגבלה נשארת במסד, ובכישלון האחרון נשמעת העזרה כי אי אפשר לנסות שוב
        prompt = WRONG_PASSWORD;
        continue;
      }
      d.say("הסיסמה שגויה");
      if (await help(line, userId)) prompt = PASSWORD_RESET;
      continue;
    }
    await recordSuccess(prisma, SCOPE, userId);

    d.say(`שלום ${user.firstName?.trim() || user.name}`);
    let { sessionVersion } = user;
    if (user.mustChangePassword) {
      const changed = await replaceTemporaryPassword(line, user);
      if (changed === null) return null;
      sessionVersion = changed;
    }
    return { ...line, userId, sessionVersion, payments: await linePayments(line.config) };
  }
}
